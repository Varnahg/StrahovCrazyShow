import { HudIcon } from "./hud-icons";
import { GameFullscreen } from "./game-fullscreen";
import { RacePanel } from "./race/panel";
import "./race/race.css";
import { RaceSession } from "./race/session";
import type { RaceEvent } from "../shared/race/contract";
import { SignalSession } from "./signal/session";
import { SignalPanel } from "./signal/panel";
import type { SignalEvent } from "../shared/signal/contract";
import "./signal/entry.css";
import { WelcomeScreen } from "./welcome-screen";
import { readAccount, saveAccountProfile, type AccountStatus } from "./account";
import { GraphicsSettingsPanel, GraphicsSettingsDialog, GraphicsApplyingOverlay, graphicsModeLabel } from "./graphics-settings";
import "./graphics-settings.css";
import { LoadingScreen } from "./loading-screen";
import { findEntryUpdate, type EntryUpdate } from "./entry-recovery";
import { observeStartupProgress, paintStartupStage } from "./startup-progress";
import { CrazyTypkaChat, CrazyTypkaChatActions, useCrazyTypka } from "./crazy-typka";
import "./welcome-screen.css";
import "./crazy-typka.css";
import { FeedbackDialog } from "./feedback";
import { CLIENT_BUILD_ID } from "./build-identity";
import { publicRenderer } from "./render-options.mjs";
import { sanitizeDiagnosticsText } from "../shared/session-diagnostics";
import type { FeedbackContext } from "../shared/feedback";
import { sessionDiagnostics } from "./session-diagnostics";
import { authorityTraceFields } from "../shared/authority-trace";
import { observeBrowserWire } from "./wire-trace";
import { getRendererInfo } from "./gpu-diagnostics";
import { requestWebGlFallback } from "./render-fallback";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine";
import { FrameInputBuffer } from "./network-input-buffer";
import { AuthorityBuffer, type ReceivedAuthority } from "./authority-buffer";
import { NetworkProbe } from "./network-probe";
import { ProductionPlayback } from "./production-playback";
import type { NetworkProbeReply } from "../shared/network-diagnostics";

import {
  benchmarkPresentation,
  assessBenchmarkFrames,
  createBenchmarkDownloads,
} from "./benchmark-presentation";
import { WorldDock } from "./world-dock";
import { PlayerChat, readChatPreferences, usePlayerChat, type ChatMode } from "./player-chat";
import "./player-chat.css";
import { HudWeather } from "./hud-status";
import { DrivingHud, FootContext, hudFrame, signedKmh, jetState } from "./hud-driving";
import { HudSettingsPanel, hudAttributes, useHudSettings } from "./hud-settings";
import {
  LIGHTING_PREVIEWS,
  isLightingPreviewMode,
  selectLightingPreview,
  type LightingPreviewMode,
  type LightingPreviewSelection,
} from "./lighting-preview";
import {
  SEASON_PREVIEWS,
  isSeasonPreviewMode,
  selectSeasonPreview,
  type SeasonPreviewMode,
} from "./season-preview";
import { currentRoomCallbacks } from "./room-callbacks";
import { AutoReconnect, disableSdkReconnect, RecoveryClient, terminalRoomError } from "./auto-reconnect";
import { DoorConnection } from "./door-connection";
import { CAD_DOOR_DEFINITIONS, CAD_DOOR_DEFINITION_HASH } from "../shared/cad-buildings";
import { WEATHER_SCENARIOS, isWeatherScenarioId, type WeatherScenarioId } from "../shared/weather-scenarios";
import "./hud.css";
import { useDialogFocus } from "./use-dialog-focus";
import {
  t,
  localizeText,
  localizeNotice,
  useLocale,
  setLocale,
  formatDate,
  formatNumber,
  plural,
} from "./i18n";
import { demoEventText } from "./i18n-content-helpers";
import { AvatarEditor } from "./avatar-editor";
import { applyAvatarPreset } from "./avatar-presets";
import { MapView } from "./minimap";
import { Journal } from "./journal";
import { entryForPlace } from "../shared/journal";
import { EmoteMenu } from "./emote-menu";
import { EMOTES, type WorldSelection } from "./interaction";
import { useState, useEffect, useRef, useMemo, useCallback, useReducer, useSyncExternalStore } from "react";
import { Client, type Room } from "@colyseus/sdk";
import type { DriveWireSocket } from "./drive-wire-socket";
import {
  DEFAULT_PROFILE,
  DEFAULT_AVATAR,
  INTERESTS,
  type Profile,
  type Player,
  type EventItem,
  type ChatMessage,
  type ChatSendResult,
  type SocialState,
  type ActivityState,
} from "../shared/types";
import {
  makeDemoEvents,
  eventStatus,
  inPeriod,
  QUIZ,
  dateKey,
} from "../shared/events";
import { sanitizeProfile } from "../shared/profile";
import { projectLocalBenchmark } from "../shared/local-benchmark";
import { PLACES, HUNT_POINTS } from "../shared/world";
import type { Game, Benchmark } from "./game";
import {
  createRenderPreferences,
  parseRenderPreferences,
  resolveVisualSettings,
  type RenderPreferences,
  type GraphicsApplicationState,
} from "../shared/render-quality";
import {
  GPU_SETTINGS_HELP_URL,
  DISPLAY_REFRESH_HELP_URL,
} from "./gpu-diagnostics";
import type { Weather } from "../shared/weather";
import { ageClientWeather } from "./weather-freshness";
import { MotionDecoder } from "../shared/motion-codec";
import {
  nextArrivals,
  transitStatus,
  type TransitArrival,
} from "../shared/transit";
import {
  PROTOCOL_VERSION,
  ownerAuthorityProgress,
  type Authority,
} from "../shared/netcode";

const readProfile = () => {
  const fallback = {
    ...DEFAULT_PROFILE,
    nickname: t("Návštěvník"),
    avatar: applyAvatarPreset(0, DEFAULT_AVATAR),
  };
  try {
    return sanitizeProfile(
      JSON.parse(localStorage.getItem("strahov.profile") || "null") || fallback,
    );
  } catch {
    return sanitizeProfile(fallback);
  }
};
const readRenderPreferences = (): RenderPreferences => {
  const firstVisit = typeof location !== "undefined" && (publicRenderer(location) ||
    (location.hostname === "127.0.0.1" && new URLSearchParams(location.search).get("previewMedium") === "1"));
  const defaults = () => firstVisit ? createRenderPreferences("medium", 60) : createRenderPreferences();
  try {
    const saved = localStorage.getItem("strahov.rendering");
    return saved ? parseRenderPreferences(JSON.parse(saved)) : defaults();
  }
  catch { return defaults(); }
};
function authMessage(code: string) {
  switch (code) {
    case "denied": return t("Přihlášení přes Google bylo zrušeno.");
    case "expired": return t("Přihlášení vypršelo. Přihlas se znovu přes Google.");
    case "login-required": return t("Pro multiplayer se přihlas přes Google.");
    case "profile-save-failed": return t("Profil se nepodařilo uložit. Zkus to znovu.");
    case "account-already-playing": return t("Tento účet už hraje v jiném okně nebo zařízení.");
    case "unavailable": return t("Přihlášení je dočasně nedostupné.");
    case "busy": return t("Příliš mnoho pokusů o přihlášení. Zkus to za minutu.");
    default: return t("Přihlášení se nepodařilo. Zkus to znovu.");
  }
}
const idleGraphicsState: GraphicsApplicationState = Object.freeze({ applying: false, phase: null, error: null, restartRequired: false });
const time = (t: number) =>
  formatDate(t, {
    timeZone: "Europe/Prague",
    hour: "2-digit",
    minute: "2-digit",
  });
const STATUS = {
  planned: "Plánováno",
  live: "Právě probíhá",
  ended: "Skončilo",
  cancelled: "Zrušeno",
};
const initialActivity: ActivityState = {
  hunt: [],
  quiz: {
    question: -1,
    deadline: 0,
    scores: {},
    running: false,
    teamScores: {},
  },
};
export function App() {
  const feedbackLocale = useLocale();
  const ai = useCrazyTypka();
  const [aiChatActive, setAiChatActive] = useState(false);
  const [startupStage, setStartupStage] = useState("import");
  const feedbackLocaleRef = useRef(feedbackLocale);
  feedbackLocaleRef.current = feedbackLocale;
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const recentFeedbackErrors = useRef<NonNullable<FeedbackContext["events"]>>([]);
  const mapDialog = useRef<HTMLElement>(null),
    mapClose = useRef<HTMLButtonElement>(null);
  const [journalOpen, setJournalOpen] = useState(false),
    [journalEntryId, setJournalEntryId] = useState<string | undefined>();
  const [emotesOpen, setEmotesOpen] = useState(false),
    [worldSelection, setWorldSelection] = useState<WorldSelection | null>(null);
  const [benchmark, setBenchmark] = useState<Benchmark | null>(null);
  const [localCollector, setLocalCollector] = useState(false),
    [benchmarkSaveNotice, setBenchmarkSaveNotice] = useState("");
  const userBenchmark = useRef(false);
  const benchmarkBuildIdentity = /^[a-f0-9]{64}$/.test(
    import.meta.env.VITE_SOURCE_SNAPSHOT_ID ?? "",
  );
  const collectorStatus = async () => {
    try {
      const response = await fetch("/api/diagnostics/status", {
        credentials: "omit",
        cache: "no-store",
      });
      if (!response.ok) return null;
      const status = await response.json();
      if (
        status.enabled === true &&
        /^[a-f0-9]{64}$/.test(status.sourceSnapshotId)
      )
        return status as { enabled: true; sourceSnapshotId: string };
    } catch {}
    return null;
  };
  useEffect(() => {
    if (benchmarkBuildIdentity)
      void collectorStatus().then((status) => setLocalCollector(!!status));
  }, []);
  const saveLocalBenchmark = async (value: Benchmark) => {
    // Capture mutable renderer counters now, before the status request yields
    // to another game frame. Also strip personal/model data before any HTTP.
    let payload: ReturnType<typeof projectLocalBenchmark> | null = null;
    try {
      payload = projectLocalBenchmark(value);
    } catch {}
    const status = await collectorStatus();
    setLocalCollector(!!status);
    if (!status) return;
    try {
      if (!payload || payload.sourceSnapshotId !== status.sourceSnapshotId)
        throw new Error("source");
      const response = await fetch("/api/diagnostics/benchmark", {
        method: "POST",
        credentials: "omit",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!response.ok) throw new Error("save");
      setBenchmarkSaveNotice(t("Výsledek uložen pouze na tomto počítači."));
    } catch {
      setBenchmarkSaveNotice(
        t("Místní uložení se nezdařilo; výsledek zůstává zde v prohlížeči."),
      );
    }
  };
  // Preserve the user's base light selection across seasonal dates. The
  // effective solver result must not overwrite the date restored by "real".
  const lightingPreviewRef = useRef<LightingPreviewSelection>({
    mode: "real", instant: null,
  });
  const [seasonPreview, setSeasonPreview] = useState(() =>
    selectSeasonPreview("real", lightingPreviewRef.current));
  const seasonPreviewRef = useRef(seasonPreview);
  const [weatherPreview, setWeatherPreview] = useState<WeatherScenarioId | null>(null);
  const weatherPreviewRef = useRef(weatherPreview);
  const previewWeatherLabel = WEATHER_SCENARIOS.find(item => item.id === weatherPreview)?.label;
  const { mode: lighting } = seasonPreview.lighting;
  const previewInstant = seasonPreview.instant;
  const [trafficPreview, setTrafficPreview] = useState<TransitArrival | null>(
    null,
  );
  const inputBuffer = useRef<FrameInputBuffer | null>(null),
    authorityBufferRef = useRef<AuthorityBuffer | null>(null),
    socketReceipts = useRef<WeakMap<Authority, number> | null>(null),
    bootstrapAuthorityRef = useRef<ReceivedAuthority | null>(null),
    wireTraceRef = useRef<ReturnType<typeof observeBrowserWire> | null>(null),
    playersById = useRef(new Map<string, Player>()),
    connectedRef = useRef(false);
  const networkProbeRef = useRef<NetworkProbe | null>(null);
  const doorConnectionRef = useRef<DoorConnection | null>(null);
  const [profile, setProfile] = useState<Profile>(readProfile),
    [mode, setMode] = useState<"menu" | "guest" | "multi">("menu"),
    [busy, setBusy] = useState(false),
    [ready, setReady] = useState(false),
    [error, setError] = useState<string | EntryUpdate>("");
  const [accountStatus, setAccountStatus] = useState<AccountStatus>({ mode: "loading", account: null });
  const [accountRewards, setAccountRewards] = useState<string[]>([]);
  const [editAccount, setEditAccount] = useState(false);
  const [accountProfile, setAccountProfile] = useState<Profile | null>(null);
  const dirtyAccountProfile = useRef(false);
  const accountDraft = useRef<Profile | null>(null);
  const profileWrite = useRef(Promise.resolve());
  const accountRef = useRef(accountStatus);
  const loggingOut = useRef(false);
  accountRef.current = accountStatus;
  useEffect(() => {
    const request = new AbortController();
    const url = new URL(location.href);
    const result = url.searchParams.get("auth");
    if (result) {
      url.searchParams.delete("auth");
      history.replaceState(history.state, "", url);
      if (result !== "success") setError(authMessage(result));
    }
    void readAccount(request.signal).then(status => {
      if (request.signal.aborted) return;
      setAccountStatus(status);
      if (status.account) {
        const draft = readProfile();
        accountDraft.current = status.account.profile ?? { ...draft, avatar: { ...draft.avatar, badge: "" } };
        setAccountProfile(accountDraft.current);
        setAccountRewards(status.account.rewards);
        setEditAccount(result === "success");
      }
    }).catch(() => {
      if (!request.signal.aborted) setAccountStatus({ mode: "closed", account: null });
    });
    return () => request.abort();
  }, []);
  const [rendererGeneration, setRendererGeneration] = useState(0);
  const [rendererCompatibility, setRendererCompatibility] = useState(false);
  const [panel, setPanel] = useState(""),
    [events, setEvents] = useState<EventItem[]>(() => makeDemoEvents()),
    [period, setPeriod] = useState("today"),
    [interest, setInterest] = useState(""),
    [selected, setSelected] = useState<string | null>(null),
    [mapDestination, setMapDestination] = useState<string | null>(null),
    [mapWaypoint, setMapWaypoint] = useState<
      { x: number; z: number } | undefined
    >(),
    [players, setPlayers] = useState<Player[]>([]),
    [selfId, setSelfId] = useState("guest");
  const [social, setSocial] = useState<SocialState>({
      attendance: [],
      contacts: [],
      requests: [],
      blocked: [],
    }),
    [channel, setChannel] = useState("global"),
    [muted, setMuted] = useState<string[]>([]);
  const chat = usePlayerChat(selfId, muted, social.blocked);
  const { forget: forgetChatChannels } = chat;
  const chatEventOccurrences = useRef(new Map<string, number>());
  useEffect(() => {
    const next = new Map(events.filter(event => !event.owner).map(event => ["event:" + event.id, event.startsAt]));
    const expired = new Set([...chatEventOccurrences.current].filter(([key, start]) => next.get(key) !== start).map(([key]) => key));
    chatEventOccurrences.current = next;
    if (expired.size) forgetChatChannels(expired);
  }, [events, forgetChatChannels]);
  const [playerChatSupported, setPlayerChatSupported] = useState(false);
  const [chatPreferences, setChatPreferences] = useState(readChatPreferences);
  const [chatMode, setChatMode] = useState<ChatMode>("idle");
  const [chatFocusRequest, setChatFocusRequest] = useState(0);
  const chatModeRef = useRef<ChatMode>("idle");
  const chatBeforeExpand = useRef<ChatMode>("idle");
  const chatOtherUiOpen = useRef(false);
  const chatReturnPointer = useRef<number | null>(null);
  const chatReturnClick = useRef(false);
  useEffect(() => {
    try { localStorage.setItem("strahov.chat", JSON.stringify(chatPreferences)); }
    catch { /* Chat preferences still apply in the current tab. */ }
  }, [chatPreferences]);
  const [activity, setActivity] = useState<ActivityState>(initialActivity),
    [team, setTeam] = useState("lime"),
    [answerSent, setAnswerSent] = useState(-1),
    [now, setNow] = useState(Date.now()),
    [weather, setWeather] = useState<Weather | null>(null),
    [toast, setToast] = useState(""),
    // null keeps the manual return visible but disabled during a fresh join.
    [connected, setConnected] = useState<boolean | null>(false);
  const [stats, setStats] = useReducer(hudFrame, null);
  const [hud, updateHud] = useHudSettings();
  const overlay = useMemo(() => hudAttributes(hud), [hud]);
  const [renderPreferences, setRenderPreferences] = useState<RenderPreferences>(readRenderPreferences);
  const renderPreferencesRef = useRef(renderPreferences);
  renderPreferencesRef.current = renderPreferences;
  const [graphicsState, setGraphicsState] = useState<GraphicsApplicationState>(idleGraphicsState);
  const graphicsStateRef = useRef(graphicsState);
  graphicsStateRef.current = graphicsState;
  const [graphicsOpen, setGraphicsOpen] = useState(false);
  const graphicsApplyOwner = useRef<Game | null>(null);
  useEffect(() => {
    try {
      localStorage.setItem(
        "strahov.rendering",
        JSON.stringify(renderPreferences),
      );
    } catch {
      /* Private mode can reject local preferences. */
    }
  }, [renderPreferences]);
  const [showForm, setShowForm] = useState(false),
    [editing, setEditing] = useState<EventItem | null>(null),
    [rewards, setRewards] = useState<string[]>(() => {
      try {
        return JSON.parse(localStorage.getItem("strahov.rewards") || "[]");
      } catch {
        return [];
      }
    });
  const multiplayerProfile = (editAccount || mode === "multi") && accountStatus.account && accountProfile;
  const activeProfile = multiplayerProfile || profile;
  const visibleRewards = multiplayerProfile ? accountRewards : rewards;
  const persistProfile = (next: Profile) => {
    const id = accountRef.current.account?.id;
    const write = profileWrite.current.then(async () => {
      if (!id || id !== accountRef.current.account?.id) throw Error("login-required");
      return saveAccountProfile(id, next);
    });
    profileWrite.current = write.then(() => {}, () => {});
    return write;
  };
  const canvas = useRef<HTMLCanvasElement>(null),
    game = useRef<Game | null>(null),
    room = useRef<Room | null>(null),
    connectionAttempt = useRef(0),
    playersRef = useRef<Player[]>([]),
    profileRef = useRef(activeProfile),
    idRef = useRef("guest"),
    modeRef = useRef(mode),
    weatherRef = useRef(weather),
    carState = useRef<any>(null);
  const applyGraphicsPreferences = useCallback(async (next: RenderPreferences): Promise<boolean> => {
    const current = game.current;
    if (graphicsApplyOwner.current) return false;
    if (current) {
      graphicsApplyOwner.current = current;
      try {
        if (!await current.applyRenderPreferences(next) || game.current !== current) return false;
      } catch { return false; }
      finally { if (graphicsApplyOwner.current === current) graphicsApplyOwner.current = null; }
    } else if (modeRef.current !== "menu") return false;
    renderPreferencesRef.current = next;
    setRenderPreferences(next);
    return true;
  }, []);
  const cancelGraphicsApply = useCallback(() => graphicsApplyOwner.current?.cancelGraphicsApply(), []);
  const openFeedback = useCallback(() => {
    if (game.current?.race?.isActive() || game.current?.signal?.isActive()) return;
    // Only one modal focus owner may remain active behind the native dialog.
    setGraphicsOpen(false);
    setJournalOpen(false);
    setEmotesOpen(false);
    setShowForm(false);
    // Keep the pending Apply owner mounted; its unmount intentionally cancels.
    if (!graphicsStateRef.current.applying) setPanel("");
    game.current?.setUiModal(true);
    if (document.pointerLockElement) document.exitPointerLock();
    setFeedbackOpen(true);
  }, []);
  const closeFeedback = useCallback(() => setFeedbackOpen(false), []);
  const captureFeedback = useCallback((signal: AbortSignal) =>
    game.current?.captureFeedback(signal) ?? Promise.resolve({
      capture: { state: "unavailable" as const, reason: "no-frame" }, image: null,
    }), []);
  const feedbackContext = useCallback((): FeedbackContext => {
    const current = game.current;
    const now = performance.now();
    return {
      clientBuildId: CLIENT_BUILD_ID,
      mode: modeRef.current === "multi" ? "multiplayer" : modeRef.current === "guest" ? "guest" : "menu",
      locale: feedbackLocaleRef.current,
      page: modeRef.current === "menu" ? "menu" : current?.ready ? "game" : "startup-error",
      userAgent: navigator.userAgent.slice(0, 512),
      renderErrors: current?.renderErrorCount ?? 0,
      renderHealth: current?.canvas.dataset.renderHealth,
      events: recentFeedbackErrors.current.filter(event => now - event.atMs <= 30000),
    };
  }, []);
  useEffect(() => {
    const record = (kind: string, detail: string) => {
      const now = performance.now();
      recentFeedbackErrors.current = [...recentFeedbackErrors.current.filter(event => now - event.atMs <= 30000),
        { atMs: now, kind, detail: sanitizeDiagnosticsText(detail, 256) }].slice(-30);
    };
    const error = (event: ErrorEvent) => record("js-error", event.message);
    const rejected = () => record("unhandled-rejection", "Asynchronous operation failed");
    const key = (event: KeyboardEvent) => {
      if (event.code !== "F8" || event.repeat || event.defaultPrevented ||
          (event.target as Element | null)?.closest("input,textarea,select,[contenteditable],[data-player-chat]")) return;
      event.preventDefault();
      openFeedback();
    };
    window.addEventListener("error", error);
    window.addEventListener("unhandledrejection", rejected);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("error", error);
      window.removeEventListener("unhandledrejection", rejected);
      window.removeEventListener("keydown", key);
    };
  }, [openFeedback]);
  if (!inputBuffer.current)
    inputBuffer.current = new FrameInputBuffer({
      now: () => performance.now(),
      canSend: () =>
        !!room.current?.connection?.isOpen &&
        connectedRef.current &&
        modeRef.current === "multi" &&
        game.current?.ready === true &&
        !game.current?.respawnPending,
      send: (inputs) => {
        const wire = wireTraceRef.current;
        if (!wire || !inputs.length) return room.current!.send("inputs", inputs);
        wire.refresh();
        const traceId = wire.inputId();
        wire.record("browser-input-batch-send", {
          traceId, inputs: inputs.map(i => ["inputEpoch" in i && typeof i.inputEpoch === "number" ? i.inputEpoch : null, i.seq]),
        });
        return room.current!.send("inputs", [{ ...inputs[0], wireTraceId: traceId }, ...inputs.slice(1)]);
      },
      onOverflow: (snapshot) => {
        sessionDiagnostics.event("network-input-overflow", {
          ...snapshot,
          droppedInputs: snapshot.queued,
        });
        try {
          const inputEpoch = authorityBufferRef.current?.inputEpoch;
          if (inputEpoch != null && connectedRef.current && modeRef.current === "multi")
            room.current?.send("resync", { inputEpoch });
        } catch (error) {
          sessionDiagnostics.event("network-send-error", {
            message: String(error),
          });
        }
      },
      onSendError: (error) =>
        sessionDiagnostics.event("network-send-error", {
          message: String(error),
        }),
    });
  authorityBufferRef.current ??= new AuthorityBuffer();
  const playbackInView = () => {
    const current = game.current;
    if (
      current?.productionPlayback && current.ready && !current.graphicsApplying &&
      connectedRef.current && room.current && modeRef.current === "multi" && !document.hidden
    )
      return current.productionPlayback;
  };
  networkProbeRef.current ??= new NetworkProbe({
    now: () => performance.now(),
    send: (request) => {
      const report = playbackInView()?.takeProbe(performance.now());
      room.current!.send("networkProbe", report ? { ...request, ...report } : request);
    },
  });
  useDialogFocus(
    panel === "map" && !journalOpen && !emotesOpen && !showForm,
    mapDialog,
    () => setPanel(""),
    mapClose,
  );
  const notice = (message: string) => setToast(message);
  const sendActivity = (kind: "race" | "signal", message: unknown) => {
    if (!connectedRef.current || modeRef.current !== "multi" || !room.current) return false;
    room.current.send(kind, message);
    return true;
  };
  const switchActivity = (kind: "race" | "signal", active: boolean) => {
    if (active) {
      setFeedbackOpen(false);
      setPanel("");
      setEmotesOpen(false);
      setJournalOpen(false);
      setShowForm(false);
    }
    game.current?.switchMinigame(active, kind);
    inputBuffer.current?.reset("prediction-reset");
    authorityBufferRef.current?.reset();
    bootstrapAuthorityRef.current = null;
    setWorldSelection(null);
    if (!active) canvas.current?.focus({ preventScroll: true });
  };
  const [race] = useState(() => new RaceSession(
    message => sendActivity("race", message.type === "join" ? { ...message, tracks: true } : message),
    active => switchActivity("race", active), notice,
  ));
  const [signalGame] = useState(() => new SignalSession(
    message => sendActivity("signal", message), active => switchActivity("signal", active), notice,
  ));
  const racing = useSyncExternalStore(race.subscribe, race.isActive);
  const searching = useSyncExternalStore(signalGame.subscribe, signalGame.isActive);
  const resetConnectionDiagnostics = () => {
    networkProbeRef.current?.reset();
    game.current?.networkTimeline.resetRttSelection();
    game.current?.resetDiagnosticContext();
  };
  const clearRoomState = (reason: "leave" | "startup-failure" | "room-left") => {
    // The SDK retains listeners until its leave handshake finishes. Retire this
    // owner first so synchronous or delayed callbacks cannot mutate a new one.
    room.current = null;
    wireTraceRef.current?.dispose();
    wireTraceRef.current = null;
    doorConnectionRef.current?.dispose();
    doorConnectionRef.current = null;
    connectedRef.current = false;
    inputBuffer.current?.reset(reason);
    socketReceipts.current = null;
    bootstrapAuthorityRef.current = null;
    authorityBufferRef.current?.reset();
    resetConnectionDiagnostics();
    playersRef.current = [];
    playersById.current.clear();
    carState.current = null;
    setConnected(reason === "room-left" && recovery.signal ? null : false);
    setPlayers([]);
    setWorldSelection(null);
    // Aborting a recovery after welcome retires the owner before onLeave.
    const currentGame = game.current;
    if (reason === "room-left" && currentGame) {
      currentGame.cancelRespawn();
      currentGame.selectTarget(null);
      currentGame.updatePlayers([currentGame.localPlayer]);
    }
  };
  const disconnectRoom = (
    reason: "leave" | "startup-failure",
    expected?: { room: Room | null; attempt: number },
  ) => {
    if (expected && room.current !== expected.room) return false;
    // A newer pending join owns its own attempt, even while the failed Game
    // still owns the old Room. Retire that Room without cancelling the join.
    if (!expected || connectionAttempt.current === expected.attempt) {
      connectionAttempt.current++;
      recovery.cancel();
    }
    const previousRoom = room.current;
    clearRoomState(reason);
    chat.reset();
    chatModeRef.current = "idle";
    setChatMode("idle");
    setSocial({ attendance: [], contacts: [], requests: [], blocked: [] });
    try { void previousRoom?.leave().catch(() => {}); }
    catch { /* A transport teardown cannot replace the original startup error. */ }
    return true;
  };
  const applyReceivedAuthority = (delivery: ReceivedAuthority, restoring = false) => {
    const { packet, receivedAt } = delivery;
    if (
      modeRef.current !== "multi" ||
      (!connectedRef.current && !restoring) ||
      !game.current?.network ||
      !game.current.ready
    )
      return false;
    const trace = packet.trace && sessionDiagnostics.isRecording ? authorityTraceFields(packet) : undefined;
    const applyStartedAtMs = trace ? performance.timeOrigin + performance.now() : 0;
    // Prediction needs the age at the worker. Delivery diagnostics measure
    // the SDK callback itself, including on coalesced and bootstrap packets.
    const socketAt = socketReceipts.current?.get(packet);
    const used = game.current.reconcile(packet, socketAt ?? receivedAt, delivery);
    // Progress is cumulative and emitted only once the real game consumes this
    // delivery. A busy renderer may still be receiving ordinary SDK messages.
    const progress = ownerAuthorityProgress(packet);
    if (progress) room.current?.send("authorityProgress", progress);
    if (trace) {
      const fields = {
        ...trace, receivedAtMs: performance.timeOrigin + receivedAt,
        applyStartedAtMs, appliedAtMs: performance.timeOrigin + performance.now(), used, ack: packet.ack,
      };
      if (wireTraceRef.current) wireTraceRef.current.record("authority-trace-applied", fields);
      else sessionDiagnostics.event("authority-trace-applied", fields);
    }
    if (!used) return false;
    inputBuffer.current?.acknowledge(packet.ack);
    return true;
  };
  const drainAuthorities = (startedAt = performance.now()) => {
    const current=room.current;
    const socket=(current?.connection as unknown as {transport?:{ws?:DriveWireSocket}} | undefined)?.transport?.ws;
    if (socket?.workerRelay && game.current?.network && game.current.ready &&
        connectedRef.current && modeRef.current==="multi") {
      socket.serviceInput(game.current.networkTimeline,startedAt);
      if (current!==room.current) return;
    }
    wireTraceRef.current?.refresh();
    if (
      modeRef.current !== "multi" ||
      !connectedRef.current ||
      !game.current?.network ||
      !game.current.ready
    )
      return;
    const bootstrap = bootstrapAuthorityRef.current;
    bootstrapAuthorityRef.current = null;
    if (bootstrap) applyReceivedAuthority(bootstrap);
    const latest = authorityBufferRef.current?.takeLatest();
    if (latest) applyReceivedAuthority(latest);
  };
  const syncNetworkStage = (currentGame: Game) => {
    currentGame.canvas.dataset.networkStage = currentGame.network
      ? connectedRef.current
        ? "connected"
        : "connecting"
      : "offline";
  };
  const changeSeasonPreview = (mode: SeasonPreviewMode) => {
    const selection = selectSeasonPreview(mode, lightingPreviewRef.current);
    seasonPreviewRef.current = selection;
    setSeasonPreview(selection);
    if (game.current) game.current.timeOverride = selection.instant;
  };
  const changeLightingPreview = (mode: LightingPreviewMode) => {
    lightingPreviewRef.current = selectLightingPreview(mode);
    changeSeasonPreview(seasonPreviewRef.current.mode);
  };
  const changeWeatherPreview = (selection: WeatherScenarioId | null) => {
    weatherPreviewRef.current = selection;
    setWeatherPreview(selection);
    game.current?.setWeatherPreview(selection);
  };
  const reward = (name: string) => {
    setRewards((previous) => {
      const next = [...new Set([...previous, name])];
      localStorage.setItem("strahov.rewards", JSON.stringify(next));
      return next;
    });
    notice(t("Odměna: {name}", { name: localizeText(name) }));
  };
  useEffect(() => {
    try { localStorage.setItem("strahov.profile", JSON.stringify(profile)); }
    catch { /* Local storage may be disabled. */ }
  }, [profile]);
  useEffect(() => {
    profileRef.current = activeProfile;
    game.current?.setProfile(activeProfile);
    const timeout = setTimeout(() => {
      if (!connectedRef.current) return;
      if (!multiplayerProfile) { room.current?.send("profile", activeProfile); return; }
      if (!dirtyAccountProfile.current) return;
      void persistProfile(activeProfile).then(saved => {
        if (accountDraft.current !== activeProfile) return;
        dirtyAccountProfile.current = false;
        accountDraft.current = saved;
        setAccountProfile(saved);
      }, () => notice(authMessage("profile-save-failed")));
    }, 300);
    return () => clearTimeout(timeout);
  }, [activeProfile, multiplayerProfile]);
  useEffect(() => {
    if (!connected) return;
    let active = true;
    const timer = setInterval(() => {
      if (!active || !connectedRef.current || game.current?.respawnPending ||
          game.current?.race?.isActive() || game.current?.signal?.isActive()) return;
      if (room.current && modeRef.current === "multi" && game.current?.network && game.current.ready)
        game.current.serviceNetworkDuringFrameGap(performance.now());
      inputBuffer.current?.flush("timer");
    }, 1000 / 30);
    const probeTimer = setInterval(() => {
      if (game.current?.race?.isActive() || game.current?.signal?.isActive()) return;
      const result = networkProbeRef.current?.poll({
        enabled:
          !!room.current?.connection?.isOpen && connectedRef.current && modeRef.current === "multi",
        ready: !!game.current?.ready,
      });
      if (result?.kind === "timeout") {
        playbackInView()?.recordTimeout(performance.now(), result.pendingMs);
        sessionDiagnostics.event("network-probe-timeout", result);
      } else if (result?.kind === "send-error")
        sessionDiagnostics.event("network-send-error", result);
    }, 1000);
    return () => {
      active = false;
      clearInterval(timer);
      clearInterval(probeTimer);
      resetConnectionDiagnostics();
    };
  }, [connected]);
  useEffect(() => {
    const interval = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(interval);
  }, []);
  useEffect(() => {
    if (!toast) return;
    const timeout = setTimeout(() => setToast(""), 5000);
    return () => clearTimeout(timeout);
  }, [toast]);
  useEffect(() => {
    const listener = () => {
      if (graphicsStateRef.current.applying) return;
      setJournalOpen(false);
      setEmotesOpen(false);
      setPanel((p) => (p === "map" ? "" : "map"));
    };
    const journal = () => {
      if (graphicsStateRef.current.applying) return;
      setEmotesOpen(false);
      setJournalOpen((open) => !open);
    };
    const emotes = () => {
      if (graphicsStateRef.current.applying) return;
      setJournalOpen(false);
      setEmotesOpen((open) => !open);
    };
    const close = () => {
      if (graphicsStateRef.current.applying) { graphicsApplyOwner.current?.cancelGraphicsApply(); return; }
      setFeedbackOpen(false);
      setJournalOpen(false);
      setEmotesOpen(false);
      setShowForm(false);
      setPanel("");
    };
    window.addEventListener("toggle-map", listener);
    window.addEventListener("toggle-journal", journal);
    window.addEventListener("toggle-emotes", emotes);
    window.addEventListener("close-world-ui", close);
    return () => {
      window.removeEventListener("toggle-map", listener);
      window.removeEventListener("toggle-journal", journal);
      window.removeEventListener("toggle-emotes", emotes);
      window.removeEventListener("close-world-ui", close);
    };
  }, []);
  chatOtherUiOpen.current = racing || searching || graphicsState.applying || feedbackOpen || journalOpen || emotesOpen || showForm || !!panel;
  const changeChatMode = useCallback((next: ChatMode) => {
    if (next === "expanded" && chatModeRef.current !== "expanded")
      chatBeforeExpand.current = chatModeRef.current;
    chatModeRef.current = next;
    game.current?.setUiModal(chatOtherUiOpen.current || next !== "idle");
    setChatMode(next);
    if (next === "idle" && !chatOtherUiOpen.current) canvas.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    if (chatOtherUiOpen.current && chatModeRef.current !== "idle") {
      chatModeRef.current = "idle";
      setChatMode("idle");
    }
    game.current?.setUiModal(chatOtherUiOpen.current || chatModeRef.current !== "idle");
  }, [feedbackOpen, journalOpen, emotesOpen, showForm, panel, ready, graphicsState.applying, chatMode, racing, searching]);
  useEffect(() => {
    const keyboard = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || event.keyCode === 229 ||
          chatModeRef.current === "idle" || chatOtherUiOpen.current) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      const next = chatModeRef.current === "expanded" ? chatBeforeExpand.current : "idle";
      changeChatMode(next);
      if (next === "composing") setChatFocusRequest(value => value + 1);
    };
    document.addEventListener("keydown", keyboard, true);
    return () => document.removeEventListener("keydown", keyboard, true);
  }, [changeChatMode]);
  useEffect(() => {
    let cancelled = false;
    let active: AbortController | undefined;
    const publish = (weather: Weather) => {
      if (cancelled) return;
      setWeather(weather);
      weatherRef.current = weather;
      game.current?.setWeather(weather);
    };
    const load = async () => {
      if (active || cancelled) return;
      if (weatherRef.current)
        publish(ageClientWeather(weatherRef.current, Date.now()));
      const request = new AbortController();
      active = request;
      const timeout = setTimeout(() => request.abort(), 20000);
      try {
        const response = await fetch("/api/weather", {
          signal: request.signal,
        });
        if (!response.ok) throw new Error("Weather refresh failed");
        publish(ageClientWeather(await response.json(), Date.now()));
      } catch {
        if (weatherRef.current)
          publish(ageClientWeather(weatherRef.current, Date.now(), true));
      } finally {
        clearTimeout(timeout);
        active = undefined;
      }
    };
    load();
    const interval = setInterval(load, 60000);
    return () => {
      cancelled = true;
      clearInterval(interval);
      active?.abort();
    };
  }, []);
  useEffect(() => {
    if (mode === "menu" || !canvas.current) return;
    const startupCanvas = canvas.current;
    sessionDiagnostics.event("mode-change", { mode });
    let cancelled = false;
    const startupAbort = new AbortController();
    setStartupStage("import");
    const stopStartupProgress = observeStartupProgress(startupCanvas, (stage) => {
      if (!cancelled && canvas.current === startupCanvas) setStartupStage(stage);
    });
    const startupConnection = mode === "multi"
      ? { room: room.current, attempt: connectionAttempt.current }
      : undefined;
    let ownedGame: Game | undefined;
    const disposeOwnedGame = () => {
      const owned = ownedGame;
      ownedGame = undefined;
      if (game.current === owned) {
        game.current = null;
        setGraphicsState(idleGraphicsState);
      }
      owned?.dispose();
    };
    modeRef.current = mode;
    (async () => {
      let pendingEngine: AbstractEngine | undefined;
      let importing = true;
      try {
        const [{ Game }, { createGameEngine, getRenderEngineSelection }] = await Promise.all([
          import("./game"),
          import("./render-engine"),
        ]);
        importing = false;
        if (cancelled || canvas.current !== startupCanvas) return;
        setStartupStage("renderer");
        const engineStarted = performance.now();
        pendingEngine = await createGameEngine(startupCanvas, {
          signal: startupAbort.signal,
        });
        if (cancelled || canvas.current !== startupCanvas) {
          pendingEngine.dispose();
          return;
        }
        const selection = getRenderEngineSelection(pendingEngine);
        setRendererCompatibility(!pendingEngine.isWebGPU);
        startupCanvas.dataset.rendererBackend = selection?.backend ?? (pendingEngine.isWebGPU ? "webgpu" : "webgl2");
        if (selection?.fallbackReason) startupCanvas.dataset.rendererFallback = selection.fallbackReason;
        sessionDiagnostics.event("renderer-ready", {
          durationMs: performance.now() - engineStarted,
          ...getRendererInfo(pendingEngine),
          backend: pendingEngine.isWebGPU ? "webgpu" : "webgl2",
          selection,
        });
        setStartupStage("world-construction");
        await paintStartupStage(startupAbort.signal);
        if (cancelled || canvas.current !== startupCanvas) {
          pendingEngine.dispose();
          return;
        }
        const g = new Game(startupCanvas, profileRef.current, pendingEngine, renderPreferencesRef.current);
        pendingEngine = undefined;
        ownedGame = g;
        game.current = g;
        g.onRendererFailure = (message) => {
          if (cancelled || game.current !== g) return;
          stopStartupProgress();
          userBenchmark.current = false;
          setReady(false);
          setError(message);
          inputBuffer.current?.reset("renderer-failure");
        };
        g.network = mode === "multi";
        if (g.network) {
          g.attachRace?.(race);
          g.signal = signalGame;
        }
        if (import.meta.env.PROD && g.network)
          g.productionPlayback = new ProductionPlayback(CLIENT_BUILD_ID, () =>
            game.current === g && connectedRef.current && !!room.current && modeRef.current === "multi",
          );
        if (g.network) g.attachDoorTimeline(doorConnectionRef.current?.timeline ?? null);
        syncNetworkStage(g);
        g.timeOverride = seasonPreviewRef.current.instant;
        g.setLocalId(idRef.current);
        setStats(null);
        g.onStats = setStats;
        g.onGraphicsState = (value) => { if (!cancelled && game.current === g) setGraphicsState(value); };
        g.onBenchmark = (value) => {
          setBenchmark(value);
          if (userBenchmark.current) {
            userBenchmark.current = false;
            if (benchmarkBuildIdentity) void saveLocalBenchmark(value);
          }
        };
        g.onSelection = setWorldSelection;
        g.onNotice = notice;
        g.onInput = (input) => {
          if (
            game.current === g &&
            g.ready &&
            room.current &&
            modeRef.current === "multi" &&
            connectedRef.current
          ) {
            wireTraceRef.current?.record("browser-input-enqueue", { inputEpoch: input.inputEpoch, inputSeq: input.seq });
            inputBuffer.current?.enqueue(input);
          }
        };
        g.onInputFrame = () => {
          if (game.current === g && g.ready) inputBuffer.current?.flush("frame");
        };
        g.onBeforeInputFrame = drainAuthorities;
        g.onNetworkDiagnostics = () =>
          room.current && connectedRef.current && modeRef.current === "multi" ? ({
          sender: inputBuffer.current?.snapshot() ?? null,
          probe: networkProbeRef.current?.snapshot() ?? null,
          authorities: authorityBufferRef.current?.snapshot() ?? null,
          roundTripScope:
            "same-client monotonic request/reply time including browser and server scheduling; not wire-only latency",
        }) : null;
        g.onPredictionReset = (priority) =>
          inputBuffer.current?.reset("prediction-reset", { priority });
        g.onAction = (action, data) => {
          if (game.current !== g) return false;
          if (action === "reward") {
            reward(String(data));
            return true;
          }
          if (!g.network || modeRef.current !== "multi" || !room.current || !connectedRef.current) return false;
          if (action === "doorResync") return doorConnectionRef.current?.requestResync() ?? false;
          room.current.send(action, data);
          return true;
        };
        if (weatherRef.current) g.setWeather(weatherRef.current);
        g.setWeatherPreview(weatherPreviewRef.current);
        await g.start();
        if (cancelled || game.current !== g || canvas.current !== startupCanvas) return;
        const health = g.renderHealth.snapshot();
        if (!g.ready || !health.valid)
          throw new Error(health.firstErrors[0]?.message ?? "Renderer nedokončil přípravu.");
        sessionDiagnostics.event("game-ready", { mode });
        if (mode === "multi") {
          g.updatePlayers(playersRef.current);
          if (carState.current) g.setCar(carState.current);
          g.setFound(activity.hunt);
          drainAuthorities();
          const rtt = networkProbeRef.current?.snapshot().predictionRoundTripMs;
          if (rtt !== null && rtt !== undefined) g.networkTimeline.setRtt(rtt);
        }
        setStartupStage("ready");
        stopStartupProgress();
        setReady(true);
        // Read-only debug/benchmark entry points, local development only.
        if (import.meta.env.DEV)
          (window as any).__strahov = {
            game: g,
            getStats: () => ({
              fps: g.engine.getFps(),
              frameTimes: [...g.frames],
              renderer: getRendererInfo(g.engine),
              players: g.avatars.size,
            }),
            setTime: (t: number | null) => (g.timeOverride = t),
            setWeather: (w: Weather) => g.setWeather(w),
          };
      } catch (e) {
        stopStartupProgress();
        pendingEngine?.dispose();
        if (cancelled) return;
        if (canvas.current !== startupCanvas || modeRef.current !== mode ||
            game.current !== (ownedGame ?? null)) {
          disposeOwnedGame();
          return;
        }
        // Initializace může uzamknout canvas na WebGPU. Retry proto vytvoří
        // novou React generaci; stávající multiplayerové připojení se zachová.
        if (!importing && !ownedGame && !pendingEngine) {
          const fallback = requestWebGlFallback(e, window.location, startupAbort.signal);
          if (fallback) {
            setStartupStage("renderer-fallback");
            sessionDiagnostics.event("renderer-fallback", fallback);
            setRendererCompatibility(true);
            setError("");
            setReady(false);
            setRendererGeneration(value => value + 1);
            return;
          }
        }
        sessionDiagnostics.event("startup-error", {
          message: String(e),
          stack: e instanceof Error ? e.stack?.slice(0, 2000) : undefined,
        });
        if (startupConnection) disconnectRoom("startup-failure", startupConnection);
        disposeOwnedGame();
        if (importing) {
          const attempt = connectionAttempt.current;
          const update = await findEntryUpdate(e, startupAbort.signal);
          if (cancelled || modeRef.current !== mode || canvas.current !== startupCanvas ||
              game.current || room.current || connectionAttempt.current !== attempt) return;
          if (update) {
            setError(update);
            return;
          }
        }
        setError(
          t("3D scénu se nepodařilo spustit: {error}", { error: String(e) }),
        );
      }
    })();
    return () => {
      cancelled = true;
      stopStartupProgress();
      startupAbort.abort();
      userBenchmark.current = false;
      disposeOwnedGame();
    };
  }, [mode, rendererGeneration]);
  const bind = (r: Room, recoverySignal?: AbortSignal) => {
    disableSdkReconnect(r);
    const inputSocket = () => {
      const ws=(r.connection as unknown as {transport?:{ws?:DriveWireSocket}} | undefined)?.transport?.ws;
      return ws?.workerRelay ? ws : undefined;
    };
    if (!recoverySignal) sessionDiagnostics.event("network-connected", {});
    // Each connection owns its dictionary and baseline; reconnect never reuses it.
    const motionDecoder = new MotionDecoder();
    let lastMotionRecovery = -Infinity;
    room.current = r;
    doorConnectionRef.current?.dispose();
    game.current?.resetRoomPrediction();
    game.current?.resetRoomCars?.();
    inputBuffer.current?.reset("room-joined");
    socketReceipts.current = null;
    wireTraceRef.current?.dispose();
    wireTraceRef.current = import.meta.env.VITE_WIRE_TRACE === "1" ? observeBrowserWire(
      () => (r.connection as unknown as { transport?: { ws?: WebSocket } }).transport?.ws,
      (kind, data) => sessionDiagnostics.event(kind, data),
      () => ({ inputQueue: inputBuffer.current?.snapshot(), authorityQueue: authorityBufferRef.current?.snapshot() }),
    ) : null;
    authorityBufferRef.current?.reset();
    bootstrapAuthorityRef.current = null;
    resetConnectionDiagnostics();
    connectedRef.current = !recoverySignal;
    setPlayerChatSupported(false);
    setConnected(recoverySignal ? null : true);
    const callbacks = currentRoomCallbacks(r, () => room.current === r);
    // Keep ownership of the attempt through the first fresh authority. The
    // socket alone must neither unlock input nor reset the retry budget.
    let finishRecovery: ((closeCode?: number) => void) | undefined;
    const restored = recoverySignal && new Promise<boolean>((resolve, reject) => {
      const aborted = () => {
        if (room.current === r) clearRoomState("room-left");
        resolve(false);
      };
      recoverySignal.addEventListener("abort", aborted, { once: true });
      finishRecovery = code => {
        recoverySignal.removeEventListener("abort", aborted);
        finishRecovery = undefined;
        if (code === undefined) resolve(true);
        else reject(Object.assign(new Error(t("Chyba spojení.")), { code }));
      };
    });
    let welcomed = false;
    let denied = false;
    const suspend = () => {
      game.current?.suspendDrivePresentation?.();
      connectedRef.current = false;
      game.current?.race?.close();
      game.current?.signal?.close();
    };
    callbacks.onDrop((code) => {
      suspend();
      inputBuffer.current?.reset("room-drop");
      sessionDiagnostics.event("network-drop", { code });
    });
    let deferredDoorResync = false;
    const doors: DoorConnection = new DoorConnection({
      definitions: CAD_DOOR_DEFINITIONS,
      definitionHash: CAD_DOOR_DEFINITION_HASH,
      isCurrent: () => room.current === r && doorConnectionRef.current === doors,
      onTimeline: timeline => {
        if (doorConnectionRef.current === doors && game.current?.network)
          game.current.attachDoorTimeline(timeline);
      },
      requestResync: () => {
        if (room.current !== r || doorConnectionRef.current !== doors) return false;
        const inputEpoch = authorityBufferRef.current?.inputEpoch;
        if (inputEpoch == null) {
          deferredDoorResync = true;
          return false;
        }
        deferredDoorResync = false;
        r.send("doorResync", { inputEpoch });
        return true;
      },
      onNotice: message => notice(t(message)),
    });
    doorConnectionRef.current = doors;
    callbacks.onMessage("doorSnapshot", (data: unknown) => doors.receiveSnapshot(data));
    callbacks.onMessage("doorDelta", (data: unknown) => doors.receiveDelta(data));
    callbacks.onMessage("doorResult", (data: unknown) => doors.receiveResult(data));
    callbacks.onMessage("networkProbe", (data: NetworkProbeReply) => {
      const socket=inputSocket();
      const measurement = networkProbeRef.current?.receive(data, socket?.receiptMs);
      if (!measurement) return;
      const status=socket?.scheduler;
      if(status)sessionDiagnostics.event("network-planner",status);
      playbackInView()?.recordRoundTrip(measurement);
      if (
        measurement.acceptedForPrediction &&
        measurement.predictionRoundTripMs !== null
      )
        game.current?.networkTimeline.setRtt(
          measurement.predictionRoundTripMs,
          measurement.socketReceivedAtMs ?? measurement.measuredAt,
        );
      sessionDiagnostics.event("network-round-trip", {
        ...measurement,
        roundTripMs: measurement.rawRoundTripMs,
        scope: measurement.socketRoundTripMs === undefined
          ? "raw includes scheduling; only uncontaminated samples feed prediction"
          : "raw includes page scheduling; socket receipt precedes page delivery",
      });
    });
    const applyActivity = (activity: ActivityState) => {
      setActivity(activity);
      game.current?.setFound(activity.hunt);
    };
    callbacks.onMessage("welcome", (data: any) => {
      if (finishRecovery && (data?.id !== idRef.current ||
          !Array.isArray(data.players) || !Array.isArray(data.activity?.hunt))) {
        clearRoomState("room-left");
        void r.leave(false).catch(() => {});
        finishRecovery(1008);
        return;
      }
      welcomed = true;
      setPlayerChatSupported(data.playerChatVersion === 1);
      if (Array.isArray(data.rewards)) setAccountRewards(data.rewards);
      idRef.current = data.id;
      setSelfId(data.id);
      game.current?.setLocalId(data.id);
      playersRef.current = data.players;
      playersById.current = new Map(data.players.map((p: Player) => [p.id, p]));
      setPlayers(data.players);
      setEvents(data.events);
      applyActivity(data.activity);
      game.current?.updatePlayers(data.players);
      if (game.current) syncNetworkStage(game.current);
    });
    callbacks.onMessage("presence", (data: Player[]) => {
      const playback = playbackInView();
      const receivedAt = playback ? performance.now() : 0;
      const previous = playersById.current;
      const next = new Map<string, Player>();
      let additions = 0;
      let validIds = true;
      for (const player of data) {
        next.set(player.id, player);
        if (!playback) continue;
        if (typeof player.id !== "string" || !player.id) validIds = false;
        else if (!previous.has(player.id) && player.id !== idRef.current) additions++;
      }
      if (playback) {
        const valid = validIds && previous.size === playersRef.current.length && next.size === data.length &&
          previous.has(idRef.current) && next.has(idRef.current);
        playback.recordAdditions(receivedAt, valid ? additions : null);
      }
      playersRef.current = data;
      playersById.current = next;
      setPlayers(data);
      game.current?.updatePlayers(data);
    });
    callbacks.onMessage("race", (data: RaceEvent) => {
      // When everyone races the main world's sequence number can stand
      // still. Its fresh return keyframe may repeat the last sequence.
      if (data.type === "left" && game.current?.race?.snapshot()?.frame.heat === data.heat)
        motionDecoder.reset();
      game.current?.race?.receive(data);
    });
    callbacks.onMessage("signal", (data: SignalEvent) => {
      if (data.type === "left" && game.current?.signal?.snapshot()?.frame.heat === data.heat)
        motionDecoder.reset();
      game.current?.signal?.receive(data);
    });
    callbacks.onMessage("traffic", (data: unknown) => game.current?.receiveTraffic(data));
    callbacks.onMessage("motion", (wire: unknown) => {
      const receivedAtMs = wireTraceRef.current ? performance.timeOrigin + performance.now() : 0;
      const packet = motionDecoder.decode(wire);
      if (!packet) {
        const now = performance.now();
        if (motionDecoder.needsKeyframe && now - lastMotionRecovery >= 1000) {
          lastMotionRecovery = now;
          sessionDiagnostics.event("network-keyframe-request", {});
          r.send("motionResync");
        }
        return;
      }
      for (const row of packet.rows) {
        const p = playersById.current.get(row[0]);
        if (p)
          Object.assign(p, {
            x: row[1],
            y: row[2],
            z: row[3],
            yaw: row[4],
            speed: row[5],
            vehicle: !!row[7],
            zone: row[8],
            grounded: row[9],
          });
      }
      game.current?.syncMotion(packet);
      wireTraceRef.current?.record("browser-motion-dispatched", { tick: packet.tick, receivedAtMs, gamePresent: !!game.current });
    });
    callbacks.onMessage("authoritative", (data: Authority) => {
      const receivedAt = performance.now();
      const socketAt = inputSocket()?.receiptMs;
      const result = authorityBufferRef.current?.offer(data, receivedAt);
      if (data?.trace && sessionDiagnostics.isRecording) {
        const trace = authorityTraceFields(data);
        if (trace) {
          const fields = {
          ...trace, receivedAtMs: performance.timeOrigin + receivedAt, buffered: result?.kind ?? "no-buffer",
          replacedPrevious: result?.kind === "queued" && result.replaced,
          rejection: result?.kind === "rejected" ? result.reason : undefined,
          };
          if (wireTraceRef.current) wireTraceRef.current.record("authority-trace-received", fields);
          else sessionDiagnostics.event("authority-trace-received", fields);
        }
      }
      if (!result || result.kind === "rejected") return;
      if (socketAt !== undefined)
        (socketReceipts.current ??= new WeakMap()).set(data, socketAt);
      if (deferredDoorResync) {
        deferredDoorResync = false;
        doors.requestResync();
      }
      if (finishRecovery) {
        const fresh = result.kind === "barrier" ? result.authority : authorityBufferRef.current?.takeLatest();
        if (!welcomed || !fresh) return;
        if ((CAD_DOOR_DEFINITIONS.length && !doors.timeline) || !applyReceivedAuthority(fresh, true)) {
          doors.requestResync();
          return;
        }
        finishRecovery();
        connectedRef.current = true;
        setConnected(true);
        sessionDiagnostics.event("network-connected", {});
        if (game.current) syncNetworkStage(game.current);
        return;
      }
      if (result.kind !== "barrier") return;
      if (
        modeRef.current === "multi" &&
        game.current?.network &&
        game.current.ready
      ) {
        bootstrapAuthorityRef.current = null;
        applyReceivedAuthority(result.authority);
      } else {
        result.authority.path = "bootstrap-barrier";
        bootstrapAuthorityRef.current = result.authority;
      }
    });
    callbacks.onMessage("events", setEvents);
    callbacks.onMessage("social", setSocial);
    callbacks.onMessage("activity", applyActivity);
    callbacks.onMessage("notice", notice);
    callbacks.onMessage("respawn-unavailable", () => {
      game.current?.cancelRespawn();
      notice("Pro návrat auta teď není volné místo. Zkus to znovu později.");
    });
    callbacks.onMessage("reward", name => {
      if (typeof name !== "string") return;
      if (!accountRef.current.account) { reward(name); return; }
      setAccountRewards(previous => previous.includes(name) ? previous : [...previous, name]);
      notice(t("Odměna: {name}", { name: localizeText(name) }));
    });
    callbacks.onMessage("car", (data: any) => {
      carState.current = data;
      game.current?.setCar(data);
    });
    callbacks.onMessage("chat", (message: ChatMessage) => chat.receive(message));
    callbacks.onMessage("chat-result", (result: ChatSendResult) => chat.result(result));
    callbacks.onMessage(
      "emote",
      ({ id, emote }: { id: string; emote: string }) => {
        const player = playersById.current.get(id);
        if (player) player.emote = emote;
        game.current?.setEmote(id, emote);
      },
    );
    callbacks.onLeave((code) => {
      if (!callbacks.dropped) suspend();
      sessionDiagnostics.event("network-disconnected", { code });
      motionDecoder.reset();
      clearRoomState("room-left");
      const currentGame = game.current;
      if (currentGame) currentGame.canvas.dataset.networkStage = `disconnected:${code}`;
      chat.fail("Chat je odpojený. Rozepsaný text zůstává v poli.");
      if (code === 4401) {
        expireAccount();
        return;
      }
      if (finishRecovery) {
        if (currentGame) syncNetworkStage(currentGame);
        finishRecovery(denied ? 1008 : code);
        return;
      }
      if (!denied && canReconnect() && recovery.onLeave(code)) return;
      notice(t("Spojení přerušeno. Použij Obnovit spojení."));
    });
    callbacks.onError((code: number, text?: string) => {
      sessionDiagnostics.event("network-error", { code, message: text });
      if (terminalRoomError(code, text)) denied = true;
      notice(text === "login-required" ? authMessage(text) : text || t("Chyba spojení."));
    });
    return restored;
  };
  const canReconnect = () => {
    const account = accountRef.current;
    return modeRef.current === "multi" && !room.current && !loggingOut.current &&
      (account.mode === "local" || (account.mode === "google" && account.account?.id === idRef.current));
  };
  const connect = async (attempt = ++connectionAttempt.current) => {
    const signal = recovery.signal;
    const account = accountRef.current;
    const expected = account.account?.id;
    if (account.mode !== "local" && !(account.mode === "google" && expected))
      throw new Error(authMessage("unavailable"));
    if (signal && !canReconnect()) return false;
    const stale = () => attempt !== connectionAttempt.current ||
      (signal && (signal.aborted || !canReconnect() || accountRef.current.mode !== account.mode));
    sessionDiagnostics.event("network-connecting", { attempt });
    let joinedRoom: Room | null = null;
    try {
      const response = await fetch("/api/session", account.mode === "google" ? {
        method: "POST", signal, headers: expected ? { "X-Strahov-Account": expected } : undefined,
      } : {
        method: "POST", signal, headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "multiplayer",
          profile: profileRef.current,
          resumeToken: sessionStorage.getItem("strahov.session"),
        }),
      });
      if (stale()) return false;
      if (response.status === 503 || response.status === 502 || response.status === 504)
        throw Object.assign(new Error(account.mode === "google" ? authMessage("unavailable") : t("Server není dostupný.")),
          { code: response.status });
      const data = await response.json();
      if (stale()) return false;
      if (account.mode === "google" && (response.status === 401 || data.error === "account-changed")) {
        expireAccount();
        return false;
      }
      if (!response.ok)
        throw Object.assign(new Error(data.error || t("Server není dostupný.")), { code: response.status });
      if ((account.mode === "google" && (!data.ticket || data.id !== expected)) ||
          (recovery.automatic && data.id !== idRef.current))
        throw new Error(t("Spojení přerušeno. Použij Obnovit spojení."));
      const endpoint = import.meta.env.VITE_MULTIPLAYER_URL || `${location.origin}/realtime`;
      const client = signal ? new RecoveryClient(endpoint) : new Client(endpoint);
      if (signal) client.http.options.signal = signal;
      joinedRoom = await client.joinById(data.worldId, {
        ...(data.ticket ? { ticket: data.ticket } : { token: data.token }),
        protocol: PROTOCOL_VERSION,
        authorityFlow: 1,
      });
      if (stale()) return false;
      const identityChanged =
        (game.current?.localId ?? idRef.current) !== data.id;
      if (data.token) sessionStorage.setItem("strahov.session", data.token);
      idRef.current = data.id;
      setSelfId(data.id);
      if (identityChanged) {
        chat.reset();
        chatModeRef.current = "idle";
        setChatMode("idle");
        setChannel("global");
        setAiChatActive(false);
        bootstrapAuthorityRef.current = null;
        authorityBufferRef.current?.reset();
        resetConnectionDiagnostics();
        carState.current = null;
        inputBuffer.current?.reset("identity-changed");
      }
      // Install identity before accepting the new connection's messages.
      game.current?.setLocalId(data.id);
      const previousRoom = room.current;
      const restored = bind(joinedRoom, signal);
      if (previousRoom && previousRoom !== joinedRoom)
        void previousRoom.leave(false).catch(() => {});
      return restored ?? true;
    } catch (error) {
      if (stale()) return false;
      sessionDiagnostics.event("network-connect-error", {
        message: String(error),
      });
      throw error;
    } finally {
      // A cancelled join still owns a live socket, but never UI listeners.
      if (joinedRoom && room.current !== joinedRoom) {
        disableSdkReconnect(joinedRoom);
        void joinedRoom.leave(false).catch(() => {});
      }
    }
  };
  const reconnect = async () => {
    if (!game.current?.ready) return false;
    return connect(++connectionAttempt.current);
  };
  const enter = async (next: "guest" | "multi") => {
    if (next === "guest") { leave(); setEditAccount(false); }
    const attempt =
      next === "multi"
        ? ++connectionAttempt.current
        : connectionAttempt.current;
    setBusy(true);
    setError("");
    try {
      if (next === "multi") {
        if (accountRef.current.mode === "google") {
          if (!accountRef.current.account || !accountProfile) throw Error(authMessage("login-required"));
          const expectedId = accountRef.current.account.id;
          const refreshed = await readAccount();
          if (refreshed.account?.id !== expectedId) throw Error("login-required");
          const saved = dirtyAccountProfile.current || !refreshed.account.profile
            ? await persistProfile(accountProfile) : refreshed.account.profile;
          if (attempt !== connectionAttempt.current) return;
          if (!saved) throw Error(authMessage("login-required"));
          dirtyAccountProfile.current = false;
          accountDraft.current = saved;
          setAccountProfile(saved);
          setAccountStatus({ mode: "google", account: { ...refreshed.account, profile: saved } });
          profileRef.current = saved;
        }
        if (!(await connect(attempt)) || attempt !== connectionAttempt.current)
          return;
      } else {
        idRef.current = "guest";
        setSelfId("guest");
        setEvents(makeDemoEvents());
        setPlayers([]);
        setActivity(initialActivity);
      }
      setMode(next);
      modeRef.current = next;
    } catch (e) {
      if (attempt !== connectionAttempt.current) return;
      const message = e instanceof Error ? e.message : String(e);
      if (message === "login-required" && accountRef.current.mode === "google") {
        expireAccount();
        return;
      }
      const detail = ["profile-save-failed", "account-already-playing"].includes(message)
        ? authMessage(message) : localizeNotice(message);
      setError(accountRef.current.mode === "google" ? detail :
        t("Multiplayer se nepřipojil. Zkontroluj spuštění serveru. {error}", { error: detail }));
    } finally {
      if (attempt === connectionAttempt.current) setBusy(false);
    }
  };
  const leave = () => {
    if (modeRef.current === "multi" && accountRef.current.account && dirtyAccountProfile.current) {
      const pending = accountDraft.current ?? profileRef.current;
      void persistProfile(pending).then(saved => {
        if (accountDraft.current === pending) {
          dirtyAccountProfile.current = false;
          accountDraft.current = saved;
          setAccountProfile(saved);
        }
      }, () => setError(authMessage("profile-save-failed")));
    }
    sessionDiagnostics.event("network-left", {});
    disconnectRoom("leave");
    modeRef.current = "menu";
    setMode("menu");
    setBusy(false);
    setReady(false);
    setJournalOpen(false);
    setEmotesOpen(false);
    setPanel("");
  };
  const expireAccount = () => {
    dirtyAccountProfile.current = false;
    accountDraft.current = null;
    leave();
    setEditAccount(false);
    setAccountProfile(null);
    setAccountRewards([]);
    setAccountStatus({ mode: "google", account: null });
    setError(authMessage("expired"));
  };
  const recovery = useMemo(() => new AutoReconnect({
    connect: reconnect,
    paused: () => !game.current?.ready || document.hidden || !navigator.onLine,
    onPending: pending => {
      if (room.current) return;
      setConnected(pending ? null : false);
      const canvas = game.current?.canvas;
      if (canvas) canvas.dataset.networkStage = pending ? "connecting" : "disconnected";
    },
    onFailure: error => {
      const message = error instanceof Error ? error.message : String(error);
      if (message === "login-required" && accountRef.current.mode === "google") {
        expireAccount();
        return;
      }
      notice(message === "account-already-playing" ? authMessage(message) :
        t("Spojení přerušeno. Použij Obnovit spojení."));
    },
  }), []);
  useEffect(() => {
    const refresh = () => recovery.refresh();
    const retire = () => disconnectRoom("leave");
    const pageHide = (event: PageTransitionEvent) => {
      if (!event.persisted) retire();
    };
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("online", refresh);
    window.addEventListener("offline", refresh);
    window.addEventListener("pageshow", refresh);
    window.addEventListener("pagehide", pageHide);
    return () => {
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("online", refresh);
      window.removeEventListener("offline", refresh);
      window.removeEventListener("pageshow", refresh);
      window.removeEventListener("pagehide", pageHide);
      retire();
    };
  }, [recovery]);
  useEffect(() => {
    if (ready) recovery.refresh();
  }, [ready, recovery]);
  const logout = async () => {
    loggingOut.current = true;
    recovery.cancel();
    setBusy(true);
    let profileFailed = false;
    try {
      if (modeRef.current === "multi" && dirtyAccountProfile.current) {
        try { await persistProfile(accountDraft.current ?? profileRef.current); }
        catch { profileFailed = true; }
        dirtyAccountProfile.current = false;
      }
      const response = await fetch("/api/auth/logout", { method: "POST" });
      if (!response.ok) throw Error("logout");
      expireAccount();
      setError(profileFailed ? authMessage("profile-save-failed") : "");
    } catch {
      setError(authMessage("unavailable"));
      notice(authMessage("unavailable"));
    } finally {
      loggingOut.current = false;
      setBusy(false);
    }
  };
  const send = (action: string, data?: unknown) => {
    if (modeRef.current !== "multi" || !connectedRef.current) {
      notice(t("Tato funkce je dostupná v připojeném multiplayeru."));
      return;
    }
    room.current?.send(action, data);
  };
  const openChat = useCallback(() => {
    game.current?.setUiModal(true);
    setJournalOpen(false);
    setEmotesOpen(false);
    setPanel("");
    changeChatMode("composing");
    setChatFocusRequest(value => value + 1);
  }, [changeChatMode]);
  const openHumanChat = (nextChannel: string) => {
    setAiChatActive(false);
    setChannel(nextChannel);
    openChat();
  };
  useEffect(() => {
    if (mode === "menu" || !ready || !chatPreferences.shortcut || panel || journalOpen ||
        emotesOpen || feedbackOpen || showForm || graphicsState.applying) return;
    const keyboard = (event: KeyboardEvent) => {
      if (event.code !== "KeyT" || chatOtherUiOpen.current || event.defaultPrevented || event.repeat || event.isComposing ||
          event.ctrlKey || event.metaKey || event.altKey ||
          (event.target as Element | null)?.closest?.("input,textarea,select,button,a,[contenteditable]")) return;
      event.preventDefault();
      if (mode === "guest") setAiChatActive(true);
      openChat();
    };
    document.addEventListener("keydown", keyboard);
    return () => document.removeEventListener("keydown", keyboard);
  }, [mode, ready, chatPreferences.shortcut, panel, journalOpen, emotesOpen, feedbackOpen, showForm, graphicsState.applying, openChat]);
  const togglePanel = useCallback((value: string) => {
    if (value === "feedback") {
      openFeedback();
      return;
    }
    if (value === "chat") {
      if (modeRef.current === "guest") setAiChatActive(true);
      openChat();
      return;
    }
    game.current?.blur();
    if (document.pointerLockElement) document.exitPointerLock();
    setEmotesOpen(false);
    if (value === "journal") {
      setJournalOpen((open) => !open);
      return;
    }
    setJournalOpen(false);
    setPanel((p) => (p === value ? "" : value));
  }, [openFeedback, openChat]);
  const openJournal = (id?: string) => {
    game.current?.blur();
    if (document.pointerLockElement) document.exitPointerLock();
    setJournalEntryId(id);
    setEmotesOpen(false);
    setJournalOpen(true);
  };
  const playEmote = (emoji: string) => {
    if (mode === "multi") send("emote", emoji);
    else game.current?.setEmote("guest", emoji);
    setEmotesOpen(false);
  };
  const event = events.find((e) => e.id === selected),
    filtered = events
      .filter(
        (e) =>
          inPeriod(e, period, now) && (!interest || e.tags.includes(interest)),
      )
      .sort((a, b) => a.startsAt - b.startsAt);
  const attendance = (id: string) =>
    social.attendance.find((a) => a.eventId === id && a.playerId === selfId);
  const selectedPlace = mapDestination || event?.placeId;
  const destination = PLACES.find((p) => p.id === selectedPlace);
  const targetPlayer =
    worldSelection?.kind === "player"
      ? players.find((p) => p.id === worldSelection.id)
      : undefined;
  const targetPlace =
    worldSelection?.kind === "place"
      ? PLACES.find((p) => p.id === worldSelection.id)
      : undefined;
  const chooseMapPlace = (id: string, openMap = false) => {
    game.current?.blur();
    if (document.pointerLockElement) document.exitPointerLock();
    setMapDestination(id);
    setMapWaypoint(undefined);
    if (openMap) setPanel("map");
  };
  const clearMapDestination = () => {
    game.current?.cancelMapRoute();
    setMapWaypoint(undefined);
    setMapDestination(null);
    setSelected(null);
  };
  const chooseMapWaypoint = (point: { x: number; z: number }) => {
    setMapWaypoint(point);
    setMapDestination(null);
    setSelected(null);
  };
  const weatherLabel =
    weather?.temperature != null
      ? `${formatNumber(weather.temperature, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} °C`
      : t("Počasí…");
  const updateAvatar = (key: string, value: any) =>
    changeProfile((p) => ({ ...p, avatar: { ...p.avatar, [key]: value } }));
  const changeProfile = (next: Profile | ((previous: Profile) => Profile)) => {
    if (!multiplayerProfile) { setProfile(next); return; }
    dirtyAccountProfile.current = true;
    const current = accountDraft.current ?? activeProfile;
    accountDraft.current = typeof next === "function" ? next(current) : next;
    setAccountProfile(accountDraft.current);
  };
  const avatarEditor = (
    <AvatarEditor
      profile={activeProfile}
      onChange={changeProfile}
      compact={mode !== "menu"}
    />
  );
  const feedbackDialog = <FeedbackDialog open={feedbackOpen} onClose={closeFeedback}
    getContext={feedbackContext} capture={captureFeedback} />;
  const chatSurfaceVisible = ready && !chatOtherUiOpen.current &&
    (chatMode !== "idle" || mode === "multi" && chatPreferences.preview === "recent");
  if (mode === "menu")
    return (
      <>
        <WelcomeScreen
          profile={activeProfile} enter={enter} busy={busy}
          authMode={accountStatus.mode}
          signedIn={Boolean(accountStatus.account)}
          openProfile={editAccount}
          onProfileChange={setEditAccount}
          logout={logout}
          error={typeof error === "string" && error ? localizeNotice(error) : undefined} locale={feedbackLocale}
          editor={avatarEditor} language={<LanguagePicker />}
          feedback={<button type="button" className="home-quiet" onClick={openFeedback} aria-keyshortcuts="F8">
            {feedbackLocale === "cs" ? "Zpětná vazba" : "Feedback"}
          </button>}
          graphics={<button type="button" className="home-quiet" disabled={busy} onClick={() => setGraphicsOpen(true)}>{t("Grafika")}</button>}
          assistant={<CrazyTypkaChat state={ai} locale={feedbackLocale} variant="compact" />}
          assistantActions={<CrazyTypkaChatActions state={ai} locale={feedbackLocale} />}
        />
        {feedbackDialog}
        {graphicsOpen && <GraphicsSettingsDialog preferences={renderPreferences} onApply={applyGraphicsPreferences} onClose={() => setGraphicsOpen(false)} />}
      </>
    );
  return (
    <main className="game-shell" data-chat-mode={chatMode} data-racing={racing} data-signal={searching} {...overlay}
      data-driving={stats?.vehicle ? (stats.driverView ? "cockpit" : "chase") : "foot"}>
      <canvas
        key={rendererGeneration}
        ref={canvas}
        tabIndex={0}
        aria-label={t("3D hra Strahov")}
        style={{ touchAction: "none" }}
        onPointerDownCapture={event => {
          chatReturnClick.current = false;
          if (chatModeRef.current === "idle" || chatOtherUiOpen.current) return;
          event.preventDefault();
          event.stopPropagation();
          chatReturnPointer.current = event.pointerId;
          chatReturnClick.current = true;
          changeChatMode("idle");
        }}
        onPointerUpCapture={event => {
          if (chatReturnPointer.current !== event.pointerId) return;
          event.preventDefault();
          event.stopPropagation();
          chatReturnPointer.current = null;
        }}
        onPointerCancelCapture={() => {
          chatReturnPointer.current = null;
          chatReturnClick.current = false;
        }}
        onClickCapture={event => {
          if (!chatReturnClick.current) return;
          event.preventDefault();
          event.stopPropagation();
          chatReturnClick.current = false;
        }}
      />
      {ready && mode === "multi" && connected && searching && (
        <div className="signal-layer"><SignalPanel session={signalGame} /></div>
      )}
      {ready && mode === "multi" && connected && !searching && (
        <RacePanel session={race} stats={stats} showEntry={!chatOtherUiOpen.current && chatMode === "idle"}
          join={() => game.current?.interact()} english={feedbackLocale !== "cs"} />
      )}
      {!ready && (
        <LoadingScreen key={rendererGeneration} stage={startupStage} locale={feedbackLocale}
          error={typeof error === "string" ? (error ? localizeNotice(error) : undefined) :
            feedbackLocale === "cs"
              ? "Herní modul se nenačetl. Je dostupná nová verze. V nové záložce zvol vstup znovu. Tato záložka zůstane otevřená."
              : "The game module did not load. An update is available. Enter again in the new tab. This tab will stay open."}
          onLeave={leave} onFeedback={openFeedback}
          rendererNotice={rendererCompatibility ? <p role="status">{t("Používá se kompatibilní režim WebGL2.")}</p> : undefined}
          recoveryAction={typeof error !== "string" ?
            <a className="primary full" data-entry-update href={error.href} target="_blank" rel="noopener noreferrer">
              {feedbackLocale === "cs" ? "Otevřít aktuální hru" : "Open the updated game"}
            </a> : <button type="button" className="secondary" data-renderer-fallback="webgl2" onClick={() => {
            const target = new URL(window.location.href);
            target.searchParams.set("renderBackend", "webgl2");
            window.location.assign(target.toString());
          }}>{t("Spustit v kompatibilním režimu (WebGL2)")}</button>}
        />
      )}
      {graphicsState.applying && !feedbackOpen && <GraphicsApplyingOverlay state={graphicsState} onCancel={cancelGraphicsApply} />}
      <header className="game-top">
        <button
          className="brand game-brand"
          onClick={leave}
          aria-label={t("Opustit demo")}
          title={t("Opustit demo")}
        >
          s<span>•</span>
        </button>
        <div className="world-status">
          <i
            aria-hidden="true"
            className={
              mode === "guest" ? "amber" : connected ? "green" : "amber"
            }
          />
          <span role="status">
            {mode === "guest"
              ? t("Samostatná prohlídka")
              : connected
                ? t("{count} na kopci · společný svět", {
                    count: formatNumber(players.length),
                  })
                : connected === null ? t("Připojuji…") : t("Odpojeno · obnov spojení")}
          </span>
          <span className="demo-badge">DEMO</span>
          {ready && mode === "multi" && connected && !racing && !searching && !stats?.vehicle && (
            <button type="button" className="signal-entry" title="Noční pátrání pro 1 až 3 hráče"
              onClick={() => {
                if (game.current?.ready && !chatOtherUiOpen.current && chatMode === "idle")
                  signalGame.join();
              }}>
              <svg width="20" height="16" viewBox="0 0 20 16" aria-hidden="true">
                <path d="M1 8h3l2-5 3 10 3-12 2 10 2-3h3" stroke="currentColor"
                  strokeWidth="1.7" fill="none" strokeLinejoin="round" />
              </svg>
              Strahov po půlnoci
            </button>
          )}
          {rendererCompatibility && <span role="status" title={t("Používá se kompatibilní režim WebGL2.")}>WebGL2</span>}
          {mode === "guest" && game.current?.terrainReview && (
            <span className="demo-badge" data-terrain-review={game.current.terrainReview.id}
              data-client-build-id={CLIENT_BUILD_ID}
              title={`${game.current.terrainReview.id} · ${CLIENT_BUILD_ID}`}>
              QA · {game.current.terrainReview.label[feedbackLocale]} · {feedbackLocale === "cs" ? "pevný pohled" : "fixed view"}
              {" · "}{CLIENT_BUILD_ID.slice(0, 12)}
            </span>
          )}
          {lighting !== "real" && (
            <button
              className="demo-badge"
              aria-label={t("Vypnout náhled osvětlení")}
              onClick={() => changeLightingPreview("real")}
            >
              {t(LIGHTING_PREVIEWS[lighting])} <span aria-hidden="true">×</span>
            </button>
          )}
          {seasonPreview.mode !== "real" && (
            <button className="demo-badge" aria-label={t("Vrátit skutečné roční období")}
              onClick={() => changeSeasonPreview("real")}>
              {t(SEASON_PREVIEWS[seasonPreview.mode])} <span aria-hidden="true">×</span>
            </button>
          )}
          {weatherPreview !== null && (
            <button className="demo-badge" aria-label={t("Vrátit skutečné počasí")}
              onClick={() => changeWeatherPreview(null)}>
              DEMO · {localizeText(previewWeatherLabel)} <span aria-hidden="true">×</span>
            </button>
          )}
          {trafficPreview && (
            <button
              className="demo-badge"
              onClick={() => {
                if (game.current) game.current.trafficPreview = undefined;
                setTrafficPreview(null);
              }}
            >
              {t("Ukázka busu")} {trafficPreview.route} ·{" "}
              {time(trafficPreview.at)} {t("· ukončit")}
            </button>
          )}
        </div>
        <div className="top-right">
          {weatherPreview !== null && <span className="small muted">{t("Údaje o skutečném počasí")}</span>}
          <HudWeather weather={weather} label={weatherLabel} />
          <span className="clock">
            {time(previewInstant ?? now)}{" "}
            <small>
              {previewInstant === null
                ? t("Praha")
                : formatDate(previewInstant, {
                    timeZone: "Europe/Prague",
                    day: "numeric",
                    month: "numeric",
                    year: "numeric",
                  }) +
                  " · " +
                  t("náhled světla · Praha")}
            </small>
          </span>
          <GameFullscreen canvas={canvas} game={game}
            visible={ready && !chatOtherUiOpen.current && chatMode === "idle" && !game.current?.terrainReview} />
          <button
            className="profile-button"
            aria-label={t("Tvoje postava")}
            title={t("Tvoje postava")}
            onClick={() => togglePanel("avatar")}
          >
            {activeProfile.nickname.slice(0, 1).toUpperCase()}
          </button>
        </div>
      </header>
      <div className="scene-labels" data-label-layer aria-hidden="true" />
      {stats?.vehicle && ready && !stats.driveSuspended && (mode === "guest" || connected) && (
        <DrivingHud kmh={signedKmh(stats.speed)} name={stats.vehicleName}
          jet={stats.flightAvailable ? jetState(stats, !!stats.charging) : undefined}
          charge={stats.flightAvailable ? stats.jetCharge : undefined}
          cockpit={stats.driverView} showDetails={hud.details} />
      )}
      {ready && hud.details && stats && !stats.vehicle && (
        <FootContext zone={stats.zone} car={stats.vehicleName} />
      )}
      {ready && mode === "multi" && !connected && (
        <button className="reconnect primary" disabled={connected === null}
          onClick={() => void recovery.manual()}>
          {connected === null ? t("Připojuji…") : t("Obnovit spojení")}
        </button>
      )}
      <WorldDock
        panel={chatMode !== "idle" ? "chat" : panel}
        journalOpen={journalOpen}
        requestCount={social.requests.length}
        chatCount={mode === "multi" && chatPreferences.preview !== "hidden"
          ? chatPreferences.preview === "badge" ? chat.unread.length : chat.privateCount : 0}
        chatNarrowCount={mode === "multi" && chatPreferences.preview !== "hidden" ? chat.unread.length : 0}
        chatShortcut={mode === "multi" && chatPreferences.shortcut}
        onToggle={togglePanel}
      />
      <div className="minimap">
        <PlayerChat chat={chat} self={selfId} channel={channel} changeChannel={setChannel}
          destinations={mode === "multi" ? [
            ...social.contacts.filter(id => !social.blocked.includes(id)).map(id => {
              const player = players.find(item => item.id === id);
              return { key: "dm:" + id, label: player?.nickname || social.names?.[id] || t("Odpojený kontakt"), available: !!player };
            }),
            ...events.filter(event => attendance(event.id)).map(event => ({ key: "event:" + event.id, label: demoEventText(event, "title") })),
          ] : []}
          connected={connected === true} supported={playerChatSupported} guest={mode === "guest"}
          aiActive={aiChatActive} showAi={setAiChatActive}
          aiActions={aiChatActive && chatSurfaceVisible ? <CrazyTypkaChatActions state={ai} locale={feedbackLocale} /> : null}
          aiContent={<CrazyTypkaChat state={ai} locale={feedbackLocale} variant="embedded"
            interactionActive={chatMode !== "idle" && aiChatActive && chatSurfaceVisible}
            visible={aiChatActive && chatSurfaceVisible} expanded={chatMode === "expanded"} />}
          mode={chatMode} onModeChange={changeChatMode} focusRequest={chatFocusRequest}
          showPrivateText={chatPreferences.showPrivateText} shortcut={chatPreferences.shortcut}
          visible={chatSurfaceVisible}
          send={payload => {
            if (!playerChatSupported || !connectedRef.current || !room.current || modeRef.current !== "multi") return false;
            room.current.send("chat", payload);
            return true;
          }} />
        <button type="button" className="chat-map-toggle" onClick={() => togglePanel("map")} aria-label={t("Mapa")}>
          <HudIcon name="map" />{t("Mapa")}
        </button>
        {hud.minimap && (
          <div className="minimap-frame">
            <MapView
              self={stats || undefined}
              players={
                mode === "multi" ? players.filter((p) => p.id !== selfId) : []
              }
              selected={selectedPlace}
              waypoint={mapWaypoint}
              planRoute={ready ? game.current?.planMapRoute : undefined}
              onClearDestination={clearMapDestination}
              onPlace={(id) => chooseMapPlace(id, true)}
              onPlayer={(id) => game.current?.selectTarget({ kind: "player", id })}
            />
            <span
              className="minimap-attribution"
              title={t(
                "Mapa © OpenStreetMap · ODbL. Prostorová předloha © IPR Praha · CC BY · 2023",
              )}
            >
              © OSM / IPR
            </span>
          </div>
        )}
      </div>
      <div
        className="controls world-keybar"
        title={t(
          "Pěšky vybíráš cíl levým tlačítkem. V autě přepíná V kameru. V kabině levým kliknutím zapneš nebo vypneš rozhlížení, Esc uvolní kurzor.",
        )}
      >
        <button
          className="world-controls-button"
          title={t("Ovládání")}
          aria-label={t("Ovládání")}
          onClick={() => togglePanel("help")}
        >
          <kbd>?</kbd>
          <span className="world-control-label" aria-hidden="true">
            {t("Ovládání")}
          </span>
        </button>
        <button
          className="world-controls-button"
          onClick={() => {
            game.current?.blur();
            setJournalOpen(false);
            setEmotesOpen((open) => !open);
          }}
          aria-label={t("Rychlá gesta (G)")}
          aria-expanded={emotesOpen}
        >
          <kbd>G</kbd>
          <span className="world-control-label" aria-hidden="true">
            {t("Rychlá gesta (G)")}
          </span>
        </button>{" "}
        {hud.details && <span className="fps">{stats?.fps || "—"} FPS</span>}
      </div>
      <button
        className="hud-flashlight"
        disabled={!ready || !!stats?.vehicle}
        aria-pressed={!!stats?.flashlight}
        aria-label={t("Svítilna (F)")}
        title={t("Svítilna (F)")}
        onClick={() => game.current?.toggleFlashlight()}
      >
        <HudIcon name="flashlight" />
        <kbd>F</kbd>
      </button>
      {stats?.hint && (
        <div className="interaction" role="status">
          <span>{localizeNotice(stats.hint)}</span>
          {hud.details && stats.vehicle && <span className="drive-help">
            {stats.driverView ? t("Klik · rozhlížení / návrat") : t("V · kokpit")}
            {stats.flightAvailable && !stats.driverView && !stats.flying && t(" · Shift · trysky")}
          </span>}
        </div>
      )}
      {toast && (
        <div className="toast" role="status">
          {localizeNotice(toast)}
        </div>
      )}
      {(targetPlayer || targetPlace || worldSelection?.kind === "hunt") && (
        <section className="target-card" aria-label={t("Vybraný cíl")}>
          <header>
            <span
              className="target-portrait"
              style={{ background: targetPlayer?.avatar.shirt || "#5d6850" }}
              aria-hidden="true"
            >
              {targetPlayer?.nickname.slice(0, 1) || (targetPlace ? "⌖" : "✦")}
            </span>
            <div>
              <h3>
                {targetPlayer?.nickname ||
                  localizeText(targetPlace?.name) ||
                  t("Hledací značka")}
              </h3>
              <small>
                {targetPlayer
                  ? t("Virtuálně online")
                  : targetPlace
                    ? t("Místo na Strahově")
                    : t("Společná výzva")}
              </small>
            </div>
            <button
              aria-label={t("Zrušit výběr cíle")}
              onClick={() => game.current?.selectTarget(null)}
            >
              ×
            </button>
          </header>
          {targetPlayer && (
            <>
              <p>
                {targetPlayer.social ? t("Rád se seznámím") : t("Na kopci")}
                {targetPlayer.firstTime ? t(" · Jdu poprvé") : ""}
                <br />
                {targetPlayer.interests.map(localizeText).join(" · ") ||
                  t("Zájmy nesdíleny")}
              </p>
              <div className="target-actions">
                {social.contacts.includes(targetPlayer.id) ? (
                  <button
                    onClick={() => {
                      openHumanChat("dm:" + targetPlayer.id);
                    }}
                  >
                    {t("Soukromá zpráva")}
                  </button>
                ) : (
                  <button
                    disabled={
                      !connected || social.blocked.includes(targetPlayer.id)
                    }
                    onClick={() => send("contact", { to: targetPlayer.id })}
                  >
                    {t("Požádat o kontakt")}
                  </button>
                )}
                {social.requests.includes(targetPlayer.id) && (
                  <button
                    onClick={() =>
                      send("contact", { to: targetPlayer.id, accept: true })
                    }
                  >
                    {t("Přijmout kontakt")}
                  </button>
                )}
                <button
                  onClick={() =>
                    setMuted((current) =>
                      current.includes(targetPlayer.id)
                        ? current.filter((id) => id !== targetPlayer.id)
                        : [...current, targetPlayer.id],
                    )
                  }
                >
                  {muted.includes(targetPlayer.id)
                    ? t("Zrušit ztlumení")
                    : t("Ztlumit")}
                </button>
                <button
                  onClick={() =>
                    send("block", {
                      to: targetPlayer.id,
                      enabled: !social.blocked.includes(targetPlayer.id),
                    })
                  }
                >
                  {social.blocked.includes(targetPlayer.id)
                    ? t("Odblokovat")
                    : t("Blokovat")}
                </button>
              </div>
            </>
          )}
          {targetPlace && (
            <>
              <p>{localizeText(targetPlace.description)}</p>
              <div className="target-actions">
                <button onClick={() => chooseMapPlace(targetPlace.id, true)}>
                  {t("Ukázat na mapě")}
                </button>
                {entryForPlace(targetPlace.id) && (
                  <button
                    onClick={() =>
                      openJournal(entryForPlace(targetPlace.id)?.id)
                    }
                  >
                    {t("Přečíst v deníku")}
                  </button>
                )}
              </div>
            </>
          )}
          {worldSelection?.kind === "hunt" && (
            <p>
              {t("Přibliž se ke značce a stiskni")} <kbd>E</kbd>
              {t(". Výběr sám úkol nesplní.")}
            </p>
          )}
        </section>
      )}
      {panel && (
        <div
          className={panel === "map" ? "map-overlay" : "panel-container"}
          onPointerDown={(e) => {
            if (panel === "map" && e.target === e.currentTarget) setPanel("");
          }}
        >
          <aside
            ref={mapDialog}
            tabIndex={-1}
            className={panel === "map" ? "map-panel" : "side-panel"}
            role={panel === "map" ? "dialog" : undefined}
            aria-modal={panel === "map" ? true : undefined}
            aria-label={panel === "map" ? t("Mapa") : undefined}
          >
            <div className="panel-heading">
              <div>
                <div className="eyebrow">{t("TVŮJ KOPEC")}</div>
                <h2>
                  {
                    {
                      events: t("Co se děje"),
                      map: t("Najdi svoje místo"),
                      people: t("Lidé na kopci"),
                      activities: t("Zkus něco společně"),
                      avatar: t("Tvoje postava"),
                      settings: t("Po tvém"),
                      help: t("Nápověda"),
                    }[panel]
                  }
                </h2>
              </div>
              <div className="crazy-panel-actions">
                <button
                  className="close"
                  ref={mapClose}
                  aria-label={t("Zavřít panel")}
                  onClick={() => setPanel("")}
                >
                  ×
                </button>
              </div>
            </div>
            {panel === "events" && (
              <>
                <div className="segmented">
                  {[
                    ["now", t("Teď")],
                    ["today", t("Dnes")],
                    ["week", t("Tento týden")],
                  ].map(([key, label]) => (
                    <button
                      className={period === key ? "selected" : ""}
                      onClick={() => {
                        setPeriod(key);
                        setSelected(null);
                      }}
                      key={key}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <div className="chips">
                  <button
                    className={!interest ? "chosen" : ""}
                    onClick={() => setInterest("")}
                  >
                    {t("Všechno")}
                  </button>
                  {INTERESTS.map((tag) => (
                    <button
                      key={localizeText(tag)}
                      className={interest === tag ? "chosen" : ""}
                      onClick={() => setInterest(tag)}
                    >
                      {localizeText(tag)}
                    </button>
                  ))}
                </div>
                {event ? (
                  <div className="event-detail">
                    <button
                      className="text-button"
                      onClick={() => setSelected(null)}
                    >
                      {t("← Všechny akce")}
                    </button>
                    <span className={"status " + eventStatus(event, now)}>
                      {localizeText(STATUS[eventStatus(event, now)])}
                    </span>
                    <h2>{demoEventText(event, "title")}</h2>
                    <p>{demoEventText(event, "description")}</p>
                    <div className="event-meta">
                      ⌖{" "}
                      {localizeText(
                        PLACES.find((p) => p.id === event.placeId)?.name,
                      )}
                      <br />◷ {time(event.startsAt)}–{time(event.endsAt)}{" "}
                      {t("· Praha")}
                    </div>
                    <p className="fiction">
                      {t("FIKTIVNÍ DEMONSTRAČNÍ UDÁLOST")}
                    </p>
                    {mode === "multi" ? (
                      <>
                        <label className="check">
                          <input
                            type="checkbox"
                            checked={attendance(event.id)?.company || false}
                            onChange={(e) =>
                              send("attend", {
                                eventId: event.id,
                                enabled: true,
                                company: e.target.checked,
                              })
                            }
                          />{" "}
                          {t("Hledám společnost")}
                        </label>
                        <button
                          className="primary full"
                          disabled={
                            !attendance(event.id) &&
                            ["ended", "cancelled"].includes(
                              eventStatus(event, now),
                            )
                          }
                          onClick={() =>
                            send("attend", {
                              eventId: event.id,
                              enabled: !attendance(event.id),
                              company: attendance(event.id)?.company || false,
                            })
                          }
                        >
                          {attendance(event.id)
                            ? t("Zrušit virtuální účast")
                            : t("Přidat se virtuálně")}
                        </button>
                        {attendance(event.id) && (
                          <button
                            className="secondary full"
                            onClick={() => {
                              openHumanChat("event:" + event.id);
                            }}
                          >
                            {t("Otevřít chat události")}
                          </button>
                        )}
                        <p className="small muted">
                          {t("Virtuálně přidáno:")}{" "}
                          {
                            social.attendance.filter(
                              (a) => a.eventId === event.id,
                            ).length
                          }
                        </p>
                        {event.owner === selfId && (
                          <div className="inline">
                            <button
                              onClick={() => {
                                setEditing(event);
                                setShowForm(true);
                              }}
                            >
                              {t("Upravit")}
                            </button>
                            <button
                              onClick={() =>
                                send("cancelEvent", { id: event.id })
                              }
                            >
                              {t("Zrušit setkání")}
                            </button>
                          </div>
                        )}
                      </>
                    ) : (
                      <p className="muted">
                        {t(
                          "V samostatné prohlídce vidíš pouze ukázkové akce. Společnost najdeš po vstupu do multiplayeru.",
                        )}
                      </p>
                    )}
                    <button
                      className="text-button"
                      onClick={() => chooseMapPlace(event.placeId, true)}
                    >
                      {t("Ukázat místo na mapě ↗")}
                    </button>
                  </div>
                ) : (
                  <div className="event-list">
                    {filtered.length === 0 && (
                      <p className="empty">
                        {t(
                          "V tomto výběru teď nic není. Zkus jiný čas nebo zájem.",
                        )}
                      </p>
                    )}
                    {filtered.map((e, i) => (
                      <button
                        className="event-card"
                        key={e.id}
                        onClick={() => setSelected(e.id)}
                      >
                        <div className={"event-art art-" + (i % 3)}>
                          <span>
                            {e.tags.includes("Hudba")
                              ? "♫"
                              : e.tags.includes("Čaj")
                                ? "♧"
                                : "✧"}
                          </span>
                          <small>{t("FIKTIVNÍ AKCE")}</small>
                        </div>
                        <div className="event-content">
                          <span className={"status " + eventStatus(e, now)}>
                            {localizeText(STATUS[eventStatus(e, now)])}
                          </span>
                          <h3>{demoEventText(e, "title")}</h3>
                          <p>
                            {localizeText(
                              PLACES.find((p) => p.id === e.placeId)?.name,
                            )}{" "}
                            <span>·</span> {time(e.startsAt)}
                          </p>
                          <div className="event-tags">
                            {e.tags.map((tag) => (
                              <span key={tag}>{localizeText(tag)}</span>
                            ))}
                            {attendance(e.id) && (
                              <span>{t("✓ Jdu virtuálně")}</span>
                            )}
                          </div>
                        </div>
                        <span className="card-arrow">↗</span>
                      </button>
                    ))}
                  </div>
                )}
                {mode === "multi" && (
                  <button
                    className="secondary full"
                    onClick={() => {
                      setEditing(null);
                      setShowForm(true);
                    }}
                  >
                    {t("＋ Založit vlastní demo setkání")}
                  </button>
                )}
              </>
            )}
            {panel === "map" && (
              <div className="map-content">
                <div className="map-canvas-area">
                  <MapView
                    big
                    onWaypoint={chooseMapWaypoint}
                    self={stats || undefined}
                    players={
                      mode === "multi"
                        ? players.filter((p) => p.id !== selfId)
                        : []
                    }
                    selected={selectedPlace}
                    waypoint={mapWaypoint}
                    planRoute={ready ? game.current?.planMapRoute : undefined}
                    onClearDestination={clearMapDestination}
                    onPlace={(id) => chooseMapPlace(id)}
                    onPlayer={(id) =>
                      game.current?.selectTarget({ kind: "player", id })
                    }
                  />
                </div>
                {destination && (
                  <section
                    className="place-map-detail"
                    aria-label={t("Vybrané místo")}
                  >
                    <h3>{localizeText(destination.name)}</h3>
                    <p>{localizeText(destination.description)}</p>
                    {entryForPlace(destination.id) && (
                      <button
                        onClick={() =>
                          openJournal(entryForPlace(destination.id)?.id)
                        }
                      >
                        {t("▤ Přečíst v deníku")}
                      </button>
                    )}
                    {destination.floor != null && (
                      <p>
                        {destination.floor < 0
                          ? t("Suterén")
                          : t("{floor}. patro / mezipatro", {
                              floor: destination.floor,
                            })}
                      </p>
                    )}
                    {destination.source && (
                      <a
                        href={destination.source}
                        target="_blank"
                        rel="noreferrer"
                      >
                        {t("Podklad místa ↗")}
                      </a>
                    )}
                    <div className="place-events">
                      {events
                        .filter(
                          (e) =>
                            e.placeId === destination.id &&
                            !e.cancelled &&
                            e.endsAt > now,
                        )
                        .sort((a, b) => a.startsAt - b.startsAt)
                        .slice(0, 4)
                        .map((e) => (
                          <button
                            key={e.id}
                            onClick={() => {
                              setSelected(e.id);
                              chooseMapPlace(e.placeId);
                              setPanel("events");
                            }}
                          >
                            <span>
                              {demoEventText(e, "title")}{" "}
                              <small
                                className="demo-badge"
                                title={t("FIKTIVNÍ AKCE")}
                              >
                                DEMO
                              </small>
                            </span>
                            <span>
                              {dateKey(e.startsAt) === dateKey(now)
                                ? t("Dnes")
                                : formatDate(e.startsAt, {
                                    dateStyle: "medium",
                                  })}{" "}
                              · {time(e.startsAt)} ↗
                            </span>
                          </button>
                        ))}
                      {!events.some(
                        (e) =>
                          e.placeId === destination.id &&
                          !e.cancelled &&
                          e.endsAt > now,
                      ) && (
                        <p className="muted">
                          {t(
                            "V tomto místě není naplánovaná další ukázková akce.",
                          )}
                        </p>
                      )}
                    </div>
                    <button
                      className="clear-destination"
                      onClick={clearMapDestination}
                    >
                      {t("Zrušit navigační cíl")}
                    </button>
                  </section>
                )}
                {!destination && (
                  <aside className="place-map-detail">
                    <h3>{t("Najdi svoje místo")}</h3>
                    <p>
                      {t(
                        "Vyber místo nebo klikni do mapy a nastav vlastní cíl.",
                      )}
                    </p>
                    <p className="small muted">
                      {t(
                        "Fialové body jsou hráči ve hře. Trasa je orientační.",
                      )}
                    </p>
                    {mapWaypoint && (
                      <button onClick={clearMapDestination}>
                        {t("Zrušit navigační cíl")}
                      </button>
                    )}
                  </aside>
                )}
                <small className="map-attribution">
                  {t(
                    "© OpenStreetMap contributors · ODbL. Parkoviště: datový podklad © IPR Praha, CC BY 4.0. Interiéry jsou orientační model.",
                  )}
                </small>
              </div>
            )}
            {panel === "avatar" && (
              <>
                {avatarEditor}
                <h3>{t("Co tě baví?")}</h3>
                <div className="chips">
                  {INTERESTS.map((tag) => (
                    <button
                      key={localizeText(tag)}
                      className={
                        activeProfile.interests.includes(tag) ? "chosen" : ""
                      }
                      onClick={() =>
                        changeProfile((p) => ({
                          ...p,
                          interests: p.interests.includes(tag)
                            ? p.interests.filter((t) => t !== tag)
                            : [...p.interests, tag],
                        }))
                      }
                    >
                      {localizeText(tag)}
                    </button>
                  ))}
                </div>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={activeProfile.social}
                    onChange={(e) =>
                      changeProfile({ ...activeProfile, social: e.target.checked })
                    }
                  />{" "}
                  {t("Rád se seznámím")}
                </label>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={activeProfile.firstTime}
                    onChange={(e) =>
                      changeProfile({ ...activeProfile, firstTime: e.target.checked })
                    }
                  />{" "}
                  {t("Jdu poprvé")}
                </label>
                <h3>{t("Tvoje odměny")}</h3>
                {visibleRewards.length ? (
                  visibleRewards.map((r) => (
                    <button
                      className="reward"
                      key={r}
                      onClick={() =>
                        updateAvatar(
                          "badge",
                          activeProfile.avatar.badge === r ? "" : r,
                        )
                      }
                    >
                      ✧ {localizeText(r)} ·{" "}
                      {activeProfile.avatar.badge === r
                        ? t("Odznak nasazený")
                        : t("Nasadit odznak")}
                    </button>
                  ))
                ) : (
                  <p className="muted">
                    {t("Odměny získáš za průzkum a kvíz.")}
                  </p>
                )}
                {mode === "multi" && accountStatus.account && (
                  <button type="button" className="secondary" disabled={busy} onClick={logout}>{t("Odhlásit se")}</button>
                )}
              </>
            )}
            {panel === "people" && (
              <>
                {mode === "guest" ? (
                  <p className="empty">
                    {t(
                      "Jsi v samostatném světě. Žádní hráči ani jejich data se sem neposílají.",
                    )}
                  </p>
                ) : (
                  <>
                    <p className="muted">
                      {t(
                        "Všichni jsou v jednom společném světě. Přezdívky nejsou ověřené identity.",
                      )}
                    </p>
                    {social.requests.map((id) => (
                      <div className="request" key={id}>
                        <strong>
                          {players.find((p) => p.id === id)?.nickname || social.names?.[id] ||
                            t("Účastník")}
                        </strong>{" "}
                        {t("žádá o soukromý kontakt.")}
                        <div className="inline">
                          <button
                            onClick={() =>
                              send("contact", { to: id, accept: true })
                            }
                          >
                            {t("Přijmout")}
                          </button>
                          <button onClick={() => send("decline", { to: id })}>
                            {t("Odmítnout")}
                          </button>
                        </div>
                      </div>
                    ))}
                    {players
                      .filter((p) => p.id !== selfId)
                      .map((p) => (
                        <div className="person" key={p.id}>
                          <div
                            className="person-icon"
                            style={{ background: p.avatar.shirt }}
                          >
                            {p.nickname.slice(0, 1)}
                          </div>
                          <div>
                            <strong>{p.nickname}</strong>
                            <p>
                              {p.social ? t("Rád se seznámím") : t("Na kopci")}
                              {p.firstTime ? t(" · Jdu poprvé") : ""}
                            </p>
                            <small>
                              {p.interests.map(localizeText).join(" · ")}
                            </small>
                            <div className="person-actions">
                              {social.contacts.includes(p.id) ? (
                                <button
                                  onClick={() => {
                                    openHumanChat("dm:" + p.id);
                                  }}
                                >
                                  {t("Zpráva")}
                                </button>
                              ) : (
                                <button
                                  disabled={social.blocked.includes(p.id)}
                                  onClick={() => send("contact", { to: p.id })}
                                >
                                  {t("Požádat o kontakt")}
                                </button>
                              )}
                              <button
                                onClick={() =>
                                  setMuted((m) =>
                                    m.includes(p.id)
                                      ? m.filter((id) => id !== p.id)
                                      : [...m, p.id],
                                  )
                                }
                              >
                                {muted.includes(p.id)
                                  ? t("Zrušit ztlumení")
                                  : t("Ztlumit")}
                              </button>
                              <button
                                onClick={() =>
                                  send("block", {
                                    to: p.id,
                                    enabled: !social.blocked.includes(p.id),
                                  })
                                }
                              >
                                {social.blocked.includes(p.id)
                                  ? t("Odblokovat")
                                  : t("Blokovat")}
                              </button>
                            </div>
                          </div>
                        </div>
                      ))}
                    {players.length < 2 && (
                      <p className="empty">
                        {t(
                          "Zatím jsi tu sám. Otevři demo ve druhém prohlížeči a potkáte se.",
                        )}
                      </p>
                    )}
                  </>
                )}
              </>
            )}
            {panel === "activities" && (
              <>
                <div className="activity-card">
                  <div className="activity-symbol">⌖</div>
                  <h3>{t("Pět zastávek na kopci")}</h3>
                  <p>
                    {t(
                      "Prozkoumej areál a najdi pět limetkových značek. U každé stiskni E. V multiplayeru postup sdílíte.",
                    )}
                  </p>
                  <div className="progress">
                    <i
                      style={{
                        width:
                          ((mode === "multi"
                            ? activity.hunt.length
                            : game.current?.found.size || 0) /
                            HUNT_POINTS.length) *
                            100 +
                          "%",
                      }}
                    />
                  </div>
                  <strong>
                    {mode === "multi"
                      ? activity.hunt.length
                      : game.current?.found.size || 0}{" "}
                    / {HUNT_POINTS.length} {t("nalezeno")}
                  </strong>
                </div>
                <div className="activity-card">
                  <div className="activity-symbol">?</div>
                  <h3>{t("Strahovský týmový kvíz")}</h3>
                  {mode === "multi" ? (
                    <>
                      {activity.quiz.running ? (
                        <>
                          <button
                            className="secondary full"
                            onClick={() => {
                              setAnswerSent(-1);
                              send("quizStart", team);
                            }}
                          >
                            {t("Přidat se do týmu")}{" "}
                            {team === "lime" ? t("Limeta") : t("Fialová")}
                          </button>
                          <p>
                            {localizeText(
                              QUIZ[activity.quiz.question]?.question,
                            )}
                          </p>
                          <span className="status live">
                            {t("Zbývá")}{" "}
                            {Math.max(
                              0,
                              Math.ceil((activity.quiz.deadline - now) / 1000),
                            )}{" "}
                            s
                          </span>
                          <div className="answers">
                            {QUIZ[activity.quiz.question]?.answers.map(
                              (a, i) => (
                                <button
                                  disabled={
                                    answerSent === activity.quiz.question
                                  }
                                  onClick={() => {
                                    send("quizAnswer", i);
                                    setAnswerSent(activity.quiz.question);
                                  }}
                                  key={localizeText(a)}
                                >
                                  {localizeText(a)}
                                </button>
                              ),
                            )}
                          </div>
                          <p>
                            {t("Limeta")} {activity.quiz.teamScores.lime || 0} :{" "}
                            {activity.quiz.teamScores.purple || 0}{" "}
                            {t("Fialová")}
                          </p>
                        </>
                      ) : (
                        <>
                          <p>
                            {t(
                              "Tři otázky, dvě party a společný kopec. Vyber tým a zahaj kvíz.",
                            )}
                          </p>
                          <select
                            value={team}
                            onChange={(e) => setTeam(e.target.value)}
                          >
                            <option value="lime">{t("Tým Limeta")}</option>
                            <option value="purple">{t("Tým Fialová")}</option>
                          </select>
                          <button
                            className="primary full"
                            onClick={() => {
                              setAnswerSent(-1);
                              send("quizStart", team);
                            }}
                          >
                            {t("Spustit / připojit se ke kvízu")}
                          </button>
                          {Object.keys(activity.quiz.scores).length > 0 && (
                            <p>
                              {t("Poslední skóre:")}{" "}
                              {activity.quiz.teamScores.lime || 0} :{" "}
                              {activity.quiz.teamScores.purple || 0}
                            </p>
                          )}
                        </>
                      )}
                    </>
                  ) : (
                    <p>
                      {t(
                        "Týmový kvíz patří do multiplayeru. Sólo můžeš objevovat značky a doručit balíček ke vstupu B6.",
                      )}
                    </p>
                  )}
                </div>
                <h3>{t("Dej o sobě vědět")}</h3>
                <div className="emotes">
                  {EMOTES.map(({ emoji: emote, label }) => (
                    <button
                      key={emote}
                      aria-label={localizeText(label)}
                      onClick={() => playEmote(emote)}
                    >
                      {emote}
                    </button>
                  ))}
                </div>
              </>
            )}
            {panel === "settings" && (
              <>
                <LanguagePicker />
                <HudSettingsPanel settings={hud} onChange={updateHud} />
                {mode === "multi" && <fieldset className="player-chat-settings">
                  <legend>{t("Chat")}</legend>
                  <label>{t("Náhled chatu")}
                    <select value={chatPreferences.preview} onChange={event => {
                      const preview = event.target.value;
                      if (preview === "recent" || preview === "badge" || preview === "hidden")
                        setChatPreferences(previous => ({ ...previous, preview }));
                    }}>
                      <option value="recent">{t("Trvalý chat")}</option>
                      <option value="badge">{t("Jen odznak")}</option>
                      <option value="hidden">{t("Skrýt náhled")}</option>
                    </select>
                  </label>
                  <label><input type="checkbox" checked={chatPreferences.shortcut}
                    onChange={event => setChatPreferences(previous => ({ ...previous, shortcut: event.target.checked }))} /> {t("Zkratka T pro chat")}</label>
                  <label><input type="checkbox" checked={chatPreferences.showPrivateText}
                    onChange={event => setChatPreferences(previous => ({ ...previous, showPrivateText: event.target.checked }))} /> {t("Zobrazovat text soukromých zpráv")}</label>
                </fieldset>}
                <GraphicsSettingsPanel preferences={renderPreferences}
                  effective={game.current?.getEffectiveVisualSettings() ?? resolveVisualSettings(renderPreferences)}
                  state={graphicsState} onApply={applyGraphicsPreferences} onCancel={cancelGraphicsApply} />
                {stats?.rendering && (
                  <p className="small muted" data-rendering-status>
                    {t("Aktuálně")}{" "}
                    {graphicsModeLabel(stats.rendering.mode)}{" "}
                    {t("· render")}{" "}
                    {Math.round(stats.rendering.renderScale * 100)} %.
                    {stats.rendering.presentationHz
                      ? t(" Zjištěný rytmus prohlížeče přibližně {hz} Hz.", {
                          hz: formatNumber(
                            Math.round(stats.rendering.presentationHz),
                          ),
                        })
                      : ""}
                  </p>
                )}
                {stats?.gpu && (
                  <details>
                    <summary>
                      {t("Použitá grafická karta a detail okolí")}
                    </summary>
                    <p>{localizeText(stats.gpu.classificationLabel)}</p>
                    <p
                      className="small"
                      data-gpu-renderer
                      style={{ overflowWrap: "anywhere" }}
                    >
                      {localizeText(stats.gpu.renderer)}
                    </p>
                    {stats.gpu.warnings.map((w) => (
                      <p className="small muted" key={localizeText(w)}>
                        {localizeText(w)}
                      </p>
                    ))}
                    <p className="small muted">
                      {t(
                        "Blízké okolí má vyšší detail, vzdálené budovy a postavy úspornější model. Všichni připojení zůstávají ve společném světě.",
                      )}
                    </p>
                    <p className="small">
                      <a
                        href={GPU_SETTINGS_HELP_URL}
                        target="_blank"
                        rel="noreferrer"
                      >
                        {t("Výkonnější GPU ve Windows ↗")}
                      </a>{" "}
                      ·{" "}
                      <a
                        href={DISPLAY_REFRESH_HELP_URL}
                        target="_blank"
                        rel="noreferrer"
                      >
                        {t("Frekvence monitoru ↗")}
                      </a>
                    </p>
                  </details>
                )}
                <BenchmarkControls
                  game={game.current}
                  result={benchmark}
                  localCollector={localCollector}
                  saveNotice={benchmarkSaveNotice}
                  onUserStart={() => {
                    userBenchmark.current = true;
                    setBenchmarkSaveNotice("");
                  }}
                />
                <label>
                  {t("Náhled osvětlení")}
                  <select
                    value={lighting}
                    onChange={(e) => {
                      if (isLightingPreviewMode(e.target.value))
                        changeLightingPreview(e.target.value);
                    }}
                  >
                    {Object.entries(LIGHTING_PREVIEWS).map(([value, label]) => (
                      <option key={value} value={value}>
                        {t(label)}
                      </option>
                    ))}
                  </select>
                </label>
                {lighting !== "real" && (
                  <p className="fiction">
                    {t("NÁHLED OSVĚTLENÍ · skutečný čas je dočasně nahrazený.")}{" "}
                    {previewInstant !== null && (
                      <time dateTime={new Date(previewInstant).toISOString()}>
                        {formatDate(previewInstant, {
                          timeZone: "Europe/Prague",
                          dateStyle: "medium",
                          timeStyle: "short",
                        })}{" "}
                        · {t("Praha")}
                      </time>
                    )}
                  </p>
                )}
                <label>
                  {t("Náhled ročního období")}
                  <select value={seasonPreview.mode} onChange={(event) => {
                    if (isSeasonPreviewMode(event.target.value)) changeSeasonPreview(event.target.value);
                  }}>
                    {Object.entries(SEASON_PREVIEWS).map(([value, label]) => (
                      <option key={value} value={value}>{t(label)}</option>
                    ))}
                  </select>
                </label>
                <p className="small">
                  {t("Sezónní vzhled je regionální odhad, nikoli aktuální měření stromů.")}
                </p>
                {seasonPreview.mode !== "real" && (
                  <p className="fiction">
                    {t("DEMO · datum pro vegetaci i oblohu je dočasně nahrazené.")}
                  </p>
                )}
                <WeatherPreviewControls selected={weatherPreview} onChange={changeWeatherPreview} />
                <div className="stat-grid">
                  <div>
                    <strong>{stats?.fps || "—"}</strong>
                    <span>FPS</span>
                  </div>
                  <div>
                    <strong>
                      {stats ? formatNumber(stats.triangles) : "—"}
                    </strong>
                    <span>{t("trojúhelníků včetně stínů")}</span>
                  </div>
                  {stats?.mainTriangles && <>
                    <div>
                      <strong>{stats.mainTriangles.current === null ? "—" : formatNumber(stats.mainTriangles.current)}</strong>
                      <span>{t("trojúhelníků v hlavním obrazu")}</span>
                    </div>
                    <div>
                      <strong>{stats.mainTriangles.maximum === null ? "—" : formatNumber(stats.mainTriangles.maximum)}</strong>
                      <span>{t("maximum hlavního obrazu")}</span>
                    </div>
                  </>}
                </div>
                <h3>{t("Počasí na Strahově")}</h3>
                <p>{localizeText(weather?.source || t("Zdroj se načítá"))}</p>
                <p>
                  {weatherLabel} {t("· vítr")}{" "}
                  {weather
                    ? formatNumber(weather.wind, { maximumFractionDigits: 1 })
                    : "—"}{" "}
                  {t("m/s · srážky (vodní ekvivalent)")} {formatNumber(weather?.rain || 0)} mm/h
                </p>
                <p className="small muted">
                  {weather?.observedAt
                    ? t("Čas dat: ") +
                      formatDate(weather.observedAt, {
                        timeZone: "Europe/Prague",
                        dateStyle: "short",
                        timeStyle: "short",
                      })
                    : t("Žádné platné měření.")}
                  <br />
                  {localizeText(weather?.cloudSource)}
                  <br />
                  {t(
                    "Denní a noční světlo odpovídá skutečné poloze Slunce nad Strahovem.",
                  )}
                </p>
                <p className="small muted">
                  {t("Vítr přichází z")}{" "}
                  {Math.round(weather?.windDirection ?? 0)}
                  {t("°; mraky používají modelové proudění ve výšce.")}{" "}
                  {localizeText(weather?.cloudWindSource)}
                </p>
                {weather?.visibility !== undefined && (
                  <p className="small muted">
                    {t("Modelová dohlednost")}:{" "}
                    {formatNumber(weather.visibility / 1000, {
                      maximumFractionDigits: 1,
                    })}{" "}
                    km
                    {weather.fieldSources?.visibility?.stale &&
                      " · " + t("model · starší data")}
                  </p>
                )}
                {(weather?.snowfall ?? 0) > 0 && (
                  <p className="small muted">
                    {t("Modelové sněžení")}: {formatNumber(weather!.snowfall!)}{" "}
                    cm/h
                    {weather?.fieldSources?.snowfall?.stale &&
                      " · " + t("model · starší data")}
                  </p>
                )}
                <a
                  href="https://weather.sh.cvut.cz/weather/"
                  target="_blank"
                  rel="noreferrer"
                >
                  {t("Meteostanice Silicon Hill ↗")}
                </a>
                <p className="small muted">
                  {t("Doplňková oblačnost / záložní počasí:")}{" "}
                  <a
                    href="https://open-meteo.com/"
                    target="_blank"
                    rel="noreferrer"
                  >
                    Open-Meteo
                  </a>
                  , CC BY 4.0.
                </p>
                <p className="small muted">
                  {t("Hvězdy a Měsíc")}:{" "}
                  <a
                    href="https://github.com/astronexus/HYG-Database"
                    target="_blank"
                    rel="noreferrer"
                  >
                    HYG v4.1 · David Nash / Astronomy Nexus
                  </a>{" "}
                  (
                  <a
                    href="https://creativecommons.org/licenses/by-sa/4.0/"
                    target="_blank"
                    rel="noreferrer"
                  >
                    CC BY-SA 4.0
                  </a>
                  ; {t("výběr a zobrazení upravené")}).{" "}
                  <a
                    href="https://svs.gsfc.nasa.gov/4720/"
                    target="_blank"
                    rel="noreferrer"
                  >
                    NASA SVS · LROC
                  </a>
                  .
                </p>
                <h3>{t("Autobusy u kolejí")}</h3>
                <p className="small muted">
                  {localizeText(transitStatus(now).label)}
                  {t(". Počet cestujících a okolní provoz jsou simulované.")}
                </p>
                {nextArrivals(now, 4).map((arrival) => (
                  <p
                    className="small"
                    key={arrival.at + arrival.sourceTripId + arrival.stopId}
                  >
                    <strong>{arrival.route}</strong> · {time(arrival.at)} ·{" "}
                    {arrival.headsign}
                  </p>
                ))}
                <a
                  href="https://pid.cz/o-systemu/opendata/"
                  target="_blank"
                  rel="noreferrer"
                >
                  {t("Jízdní řád PID · zdroj dat ↗")}
                </a>
                {mode === "guest" && (
                  <button
                    className="primary"
                    onClick={() => {
                      const arrival = game.current?.previewTransit();
                      if (arrival) {
                        setTrafficPreview(arrival);
                        setPanel("");
                      }
                    }}
                  >
                    {t("Ukázka příjezdu a cestujících")}
                  </button>
                )}
                {trafficPreview && (
                  <>
                    <p className="fiction">
                      {t("UKÁZKA DOPRAVY ·")} {time(trafficPreview.at)}
                      {t(", linka")} {trafficPreview.route}
                      {t(". Herní NPC představují fiktivní cestující.")}
                    </p>
                    <button
                      onClick={() => {
                        if (game.current)
                          game.current.trafficPreview = undefined;
                        setTrafficPreview(null);
                      }}
                    >
                      {t("Vrátit dopravu na skutečný čas")}
                    </button>
                  </>
                )}
                <button
                  className="secondary full"
                  disabled={!ready}
                  onClick={() => game.current?.requestRespawn()}
                >
                  {t("Vrátit se na start")}
                </button>
                <button className="text-button" onClick={leave}>
                  {t("Opustit demo")}
                </button>
              </>
            )}
            {panel === "help" && (
              <>
                <p className="fiction">
                  {t(
                    "Ukázkové akce jsou fiktivní. Přítomnost ve hře neznamená skutečnou návštěvu místa.",
                  )}
                </p>{" "}
                <h3>{t("Ovládání")}</h3>
                <p className="small muted">
                  {t(
                    "W / S pohyb · A / D doleva a doprava · Shift běh · mezerník skok · E interakce · R návrat · M mapa · J deník · G gesta (1–4) · Esc zavře nabídku nebo uvolní kurzor. Pěšky se díváš z první osoby. Kliknutím zachytíš myš, dalším kliknutím vybereš cíl uprostřed obrazu. Rozhlížet se dá i tažením pravým tlačítkem.",
                  )}
                </p>
                <p className="small muted">
                  {t(
                    "V autě W přidává plyn, S brzdí a po zastavení couvá. A/D zatáčí, mezerník přibrzdí zadní kola pro smyk. Po zastavení vystoupíš klávesou E.",
                  )}
                </p>
                <p className="small muted">
                  {t(
                    "Klávesou V přepínáš kabinu a vnější pohled. V kabině klikni levým tlačítkem a rozhlížej se myší bez držení. Dalším kliknutím nebo Esc se podíváš dopředu a uvolníš kurzor. Vně auta měníš vzdálenost kolečkem.",
                  )}
                </p>
                <p className="small muted">
                  {t(
                    "Roadster má omezenou zásobu energie. Drž Shift pro tah a vzlet, W/S řídí tah vpřed a vzad, A/D zatáčí. Ve vyšší poloze uděláš výkrut klávesami Q/X. Mezerník přeruší tah pro přistání. Na zemi uvolni Shift pro dobití trysek.",
                  )}
                </p>
                <p className="small muted">
                  {t(
                    "Mapový podklad © OpenStreetMap contributors, ODbL. Polohy korun podle ortofota: datový podklad © IPR Praha, 2024, CC BY 4.0. Měsíc: NASA SVS / LROC / Arizona State University. Model autobusu: Innerscene, CC0.",
                  )}
                </p>
                <p>{t("F zapne nebo vypne svítilnu při chůzi.")}</p>
                <p>
                  {t(
                    "Přezdívka není účet ani ověřená identita. Demo neověřuje bydliště. Vzhled se uloží jen v tomto prohlížeči.",
                  )}
                </p>
              </>
            )}
          </aside>
        </div>
      )}
      {showForm && (
        <EventForm
          event={editing}
          onClose={() => setShowForm(false)}
          onSave={(data) => {
            send("saveEvent", data);
            setShowForm(false);
          }}
        />
      )}
      <Journal
        open={journalOpen}
        initialEntryId={journalEntryId}
        onClose={() => setJournalOpen(false)}
        onPlace={(id) => {
          setJournalOpen(false);
          chooseMapPlace(id, true);
        }}
      />
      <EmoteMenu
        open={emotesOpen}
        onClose={() => setEmotesOpen(false)}
        onChoose={playEmote}
      />
      {feedbackDialog}
    </main>
  );
}
const WEATHER_PREVIEW_DESCRIPTIONS: Record<WeatherScenarioId, string> = {
  clear: "Modrá obloha a dobrá dohlednost.",
  "mainly-clear": "Pár mraků na jinak jasné obloze.",
  "partly-cloudy": "Mraky se střídají s projasněním.",
  "cloud-breaks": "Rychlé mraky střídavě zakrývají Slunce a Měsíc.",
  overcast: "Souvislé mraky a měkké rozptýlené světlo.",
  haze: "Vzdálené budovy mizí v jemném oparu.",
  fog: "Hustá mlha zkracuje dohlednost.",
  "rime-fog": "Mrazivá mlha s velmi malou dohledností. Povrchy nenamrzají.",
  drizzle: "Jemné drobné kapky.",
  "dense-drizzle": "Hustší mrholení a kratší dohlednost.",
  "rain-light": "Řídký lehký déšť.",
  rain: "Vytrvalý déšť pod zataženou oblohou.",
  "rain-heavy": "Hustý déšť výrazně omezuje dohlednost.",
  showers: "Silnější déšť pod roztrhanými mraky.",
  "freezing-drizzle": "Drobné kapky v mrazu. Led se na zemi netvoří.",
  "freezing-rain": "Déšť v mrazu. Led se na zemi netvoří.",
  "snow-light": "Řídké pomalé vločky bez sněhové pokrývky.",
  snow: "Sněhové vločky unášené větrem.",
  "snow-heavy": "Husté sněžení s velmi krátkou dohledností.",
  blizzard: "Poryvy západního větru ženou sníh přes cestu. Dohlednost klesá na 180 m.",
  "snow-grains": "Jemné drobné sněhové částice.",
  "snow-showers": "Sněžení pod roztrhanými mraky.",
  mixed: "Déšť a sněhové vločky padají společně.",
  thunderstorm: "Tmavá obloha, prudký déšť a silný vítr. Blesky nejsou součástí ukázky.",
  hail: "Rychlé drobné kroupy bez hromadění na zemi.",
  wind: "Silný západní vítr rozhýbe mraky a srážky.",
  "unknown-precipitation": "Orientační déšť pro srážky bez známého druhu.",
};

export function WeatherPreviewControls({selected,onChange}:{selected:WeatherScenarioId|null;onChange:(id:WeatherScenarioId|null)=>void}) {
  return <>
    <label>{t("Ukázka počasí")}
      <select value={selected ?? "real"} onChange={event => {
        const value = event.target.value;
        if (value === "real") onChange(null);
        else if (isWeatherScenarioId(value)) onChange(value);
      }}>
        <option value="real">{t("Skutečné počasí")}</option>
        {WEATHER_SCENARIOS.map(item => <option key={item.id} value={item.id}>{localizeText(item.label)}</option>)}
      </select>
    </label>
    {selected !== null && <p className="fiction">
      <strong>{t("DEMO · ukázka počasí")}</strong>{" "}
      {localizeText(WEATHER_PREVIEW_DESCRIPTIONS[selected])}{" "}
      {t("Skutečná data se dál aktualizují a najdeš je níže.")}{" "}
      <button onClick={() => onChange(null)}>{t("Vrátit skutečné počasí")}</button>
    </p>}
  </>;
}

function LanguagePicker() {
  const locale = useLocale();
  return (
    <label className="language-picker">
      {t("Jazyk")}
      <select
        value={locale}
        onChange={(event) =>
          setLocale(event.target.value === "cs" ? "cs" : "en")
        }
      >
        <option value="cs" lang="cs">
          Čeština
        </option>
        <option value="en" lang="en">
          English
        </option>
      </select>
    </label>
  );
}
function BenchmarkControls({
  game,
  result,
  localCollector,
  saveNotice,
  onUserStart,
}: {
  game: Game | null;
  result: Benchmark | null;
  localCollector: boolean;
  saveNotice: string;
  onUserStart: () => void;
}) {
  useLocale();
  const [running, setRunning] = useState(false);
  const [downloadError, setDownloadError] = useState(false);
  const downloads = useMemo(() => createBenchmarkDownloads(), []);
  const frameAssessment = useMemo(
    () => result ? assessBenchmarkFrames(result) : null,
    [result],
  );
  const resultJSON = useMemo(
    () =>
      result ? JSON.stringify(benchmarkPresentation(result), null, 2) : "",
    [result],
  );
  useEffect(() => () => downloads.dispose(), [downloads]);
  const downloadFullRecord = () => {
    if (!result) return;
    try {
      downloads.download(result);
      setDownloadError(false);
    } catch {
      setDownloadError(true);
    }
  };
  const active = running || !!game?.benchmark;
  useEffect(() => {
    setRunning(false);
    setDownloadError(false);
  }, [result]);
  return (
    <div className="benchmark">
      <button
        className="secondary full"
        disabled={!game?.ready || active}
        onClick={() => {
          if (game?.startBenchmark()) {
            onUserStart();
            setRunning(true);
          }
        }}
      >
        {active ? t("Měřím 10 sekund…") : t("Změřit FPS po dobu 10 sekund")}
      </button>
      <p className="small muted">
        {t("Během měření se automatická kvalita nemění.")}
      </p>
      {localCollector && (
        <p className="small muted">
          {t("Výsledek se uloží pouze na tomto počítači.")}
        </p>
      )}
      {saveNotice && (
        <p className="small muted" role="status">
          {localizeNotice(saveNotice)}
        </p>
      )}
      {result && (
        <>
          {(result.renderErrorCount > 0 || result.assetLoadErrorCount > 0 || result.renderHealth?.valid === false) && (
            <p role="alert">
              {t(
                "Měření je neplatné: prostředí obsahuje chybu vykreslování nebo načtení modelů. Obnov stránku před dalším měřením.",
              )}
            </p>
          )}
          {frameAssessment && (
            <>
              <p role={frameAssessment.status === "failed" ? "alert" : "status"}>
                <strong>{t(frameAssessment.status === "failed"
                  ? "Plynulost vzorku nevyhovuje."
                  : frameAssessment.status === "passed"
                    ? "Krátký snímkový vzorek splnil limity."
                    : "Plynulost vzorku nelze spolehlivě vyhodnotit.")}</strong>
              </p>
              <p className="small muted">
                {t("Krátké měření samo neověřuje plynulost chůze ani stabilitu připojení.")}
              </p>
              {frameAssessment.metrics && (
                <p className="small muted">
                  {t("Nejdelší snímek: {duration} ms · snímky od {threshold} ms: {count}.", {
                    duration: formatNumber(frameAssessment.metrics.maxMs, { maximumFractionDigits: 1 }),
                    threshold: formatNumber(frameAssessment.policy.hitchThresholdMs),
                    count: formatNumber(frameAssessment.metrics.hitches),
                  })}
                </p>
              )}
            </>
          )}
          <p>
            <strong>{formatNumber(result.averageFps)} FPS</strong> ·{" "}
            {t(
              plural(result.avatars, {
                one: "{count} avatar",
                few: "{count} avataři",
                other: "{count} avatarů",
              }),
              { count: formatNumber(result.avatars) },
            )}{" "}
            · p95{" "}
            {formatNumber(result.p95FrameMs, {
              minimumFractionDigits: 1,
              maximumFractionDigits: 1,
            })}{" "}
            ms · p99{" "}
            {formatNumber(result.p99FrameMs, {
              minimumFractionDigits: 1,
              maximumFractionDigits: 1,
            })}{" "}
            ms
          </p>
          <p className="small muted">
            {t("Rozlišení")} {result.viewport.width} × {result.viewport.height}
            {t("; render")} {result.renderResolution.width} ×{" "}
            {result.renderResolution.height}
            {t(". Tento výsledek platí jen pro uvedený adaptér a scénu.")}
          </p>
          <details>
            <summary>{t("Podrobnosti měření")}</summary>
            <button className="secondary" onClick={downloadFullRecord}>
              {t("Stáhnout úplný záznam")}
            </button>
            {downloadError && (
              <p role="alert">
                {t("Záznam se nepodařilo stáhnout. Zkus to znovu.")}
              </p>
            )}
            <pre id="benchmark-result">{resultJSON}</pre>
          </details>
        </>
      )}
    </div>
  );
}
function EventForm({
  event,
  onClose,
  onSave,
}: {
  event: EventItem | null;
  onClose: () => void;
  onSave: (data: any) => void;
}) {
  useLocale();
  const dialog = useRef<HTMLFormElement>(null);
  useDialogFocus(true, dialog, onClose);
  const [formError, setFormError] = useState("");
  const [title, setTitle] = useState(event?.title || ""),
    [description, setDescription] = useState(event?.description || ""),
    [placeId, setPlaceId] = useState(event?.placeId || "club6"),
    [minutes, setMinutes] = useState(
      event
        ? Math.max(0, Math.round((event.startsAt - Date.now()) / 60000))
        : 30,
    ),
    [duration, setDuration] = useState(
      event ? Math.round((event.endsAt - event.startsAt) / 60000) : 60,
    );
  return (
    <div className="modal-backdrop">
      <form
        noValidate
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-label={event ? t("Upravit setkání") : t("Potkáme se na kopci?")}
        className="modal"
        onSubmit={(e) => {
          e.preventDefault();
          if (!title.trim()) {
            setFormError("Zadej název setkání.");
            return;
          }
          if (
            !Number.isFinite(minutes) ||
            !Number.isFinite(duration) ||
            minutes < 0 ||
            minutes > 10080 ||
            duration < 5 ||
            duration > 1440
          ) {
            setFormError(
              "Zadej platný začátek (0–10080 minut) a délku (5–1440 minut).",
            );
            return;
          }
          onSave({
            id: event?.id,
            title,
            description,
            placeId,
            startsAt: Date.now() + minutes * 60000,
            endsAt: Date.now() + (minutes + duration) * 60000,
          });
        }}
      >
        <div className="panel-heading">
          <h2>{event ? t("Upravit setkání") : t("Potkáme se na kopci?")}</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label={t("Zavřít panel")}
          >
            ×
          </button>
        </div>
        <p className="fiction">{t("FIKTIVNÍ DEMONSTRAČNÍ SETKÁNÍ")}</p>
        {formError && (
          <p role="alert" className="error">
            {localizeText(formError)}
          </p>
        )}
        <label>
          {t("Název")}
          <input
            required
            maxLength={80}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>
        <label>
          {t("Popis")}
          <textarea
            maxLength={600}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        </label>
        <label>
          {t("Místo")}
          <select value={placeId} onChange={(e) => setPlaceId(e.target.value)}>
            {PLACES.map((p) => (
              <option key={p.id} value={p.id}>
                {localizeText(p.name)}
              </option>
            ))}
          </select>
        </label>
        <div className="inline">
          <label>
            {t("Za kolik minut")}
            <input
              type="number"
              min="0"
              max="10080"
              value={minutes}
              onChange={(e) => setMinutes(Number(e.target.value))}
            />
          </label>
          <label>
            {t("Délka (minuty)")}
            <input
              type="number"
              min="5"
              max="1440"
              value={duration}
              onChange={(e) => setDuration(Number(e.target.value))}
            />
          </label>
        </div>
        <button className="primary full">
          {event ? t("Uložit změny") : t("Založit setkání")}
        </button>
        <p className="small muted">
          {t(
            "Setkání vlastní tvoje dočasná relace. Po restartu serveru demonstrační setkání zaniknou.",
          )}
        </p>
      </form>
    </div>
  );
}
