import { Client, CloseCode, ErrorCode } from "@colyseus/sdk";

// StrahovRoom releases the seat, actor and input queue on leave. The SDK
// would otherwise reconnect to that seat and replay its buffered messages.
export function disableSdkReconnect(room: { reconnection: { enabled: boolean } }) {
  room.reconnection.enabled = false;
}

/** joinById only exposes the Room after the WebSocket handshake. Use the SDK
 * factory to cover the gap between the HTTP reservation and that handshake. */
export class RecoveryClient extends Client {
  protected override createRoom<T>(name: string, schema?: new (...args: any[]) => T) {
    const signal = this.http.options.signal;
    signal?.throwIfAborted();
    const room = super.createRoom<T>(name, schema);
    disableSdkReconnect(room);
    signal?.addEventListener("abort", () => room.connection.close(), { once: true });
    return room;
  }
}

function recoverableClose(code: number) {
  return code === CloseCode.ABNORMAL_CLOSURE || code === CloseCode.NO_STATUS_RECEIVED ||
    code === CloseCode.GOING_AWAY || code === CloseCode.MAY_TRY_RECONNECT ||
    code === CloseCode.FAILED_TO_RECONNECT;
}

// The old socket can still occupy the identity until the server misses two
// pongs (3 s intervals). Always request a fresh ticket on the next attempt.
const delaysMs = [500, 1000, 2000, 4000, 6000, 10000];
// Only for recovery. Includes session, matchmaking, socket and first authority.
const attemptTimeoutMs = 12_000;

export function terminalRoomError(code?: number | string, message?: string) {
  return code === 401 || code === 403 || code === 4401 || code === 1008 ||
    code === CloseCode.CONSENTED || code === ErrorCode.AUTH_FAILED ||
    message === "login-required" || message === "account-changed" || message === "account-disabled" ||
    message === "origin-denied" || message === "profile-required";
}

function transientFailure(error: unknown) {
  if (!error || typeof error !== "object") return false;
  const { code, message, name } = error as { code?: number | string; message?: string; name?: string };
  // Google matchmaking rejects a still occupied account explicitly. Local
  // onAuth uses one message for both a busy seat and an invalid resume token.
  if ((code == null || code === ErrorCode.AUTH_FAILED || code === ErrorCode.APPLICATION_ERROR) &&
      (message === "account-already-playing" || message === "Platná multiplayerová relace je vyžadována."))
    return true;
  if (terminalRoomError(code, message)) return false;
  if (typeof code === "number") return recoverableClose(code) || [408, 502, 503, 504].includes(code);
  // fetch throws TypeError offline. SDK 0.18 wraps that or a pre-join socket
  // error in a MatchMakeError, sometimes without a close code.
  return name === "TypeError" ||
    (name === "MatchMakeError" && (code == null || typeof code === "string"));
}

type Options = {
  connect: (signal: AbortSignal) => Promise<boolean>;
  paused?: () => boolean;
  onPending?: (pending: boolean) => void;
  onFailure?: (error: unknown) => void;
};

/** One owner for both the manual button and a bounded series of fresh joins. */
export class AutoReconnect {
  private owner: AbortController | null = null;
  private auto = false;
  private timer?: ReturnType<typeof setTimeout>;
  private waiting: number | null = null;

  constructor(private readonly options: Options) {}

  get signal() { return this.owner?.signal; }
  get automatic() { return this.owner !== null && this.auto; }

  onLeave(code: number): boolean {
    if (!recoverableClose(code)) {
      this.cancel();
      return false;
    }
    if (!this.owner) this.schedule(this.begin(true), 0);
    return true;
  }

  async manual(): Promise<boolean> {
    if (this.owner) return false;
    return this.attempt(this.begin(false), delaysMs.length);
  }

  /** Hidden tabs can throttle timers for minutes. Don't spend attempts there,
   * and let visibility/online events wake only an already scheduled retry. */
  refresh() {
    const owner = this.owner;
    if (!owner || this.waiting === null) return;
    clearTimeout(this.timer);
    this.timer = undefined;
    if (!this.options.paused?.()) void this.attempt(owner, this.waiting + 1);
  }

  cancel() {
    const owner = this.owner;
    if (!owner) return;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.waiting = null;
    this.owner = null;
    owner.abort();
    this.options.onPending?.(false);
  }

  private begin(automatic: boolean) {
    this.auto = automatic;
    const owner = this.owner = new AbortController();
    this.options.onPending?.(true);
    return owner;
  }

  private schedule(owner: AbortController, index: number) {
    if (owner !== this.owner) return;
    this.waiting = index;
    if (!this.options.paused?.()) this.timer = setTimeout(() => this.refresh(), delaysMs[index]);
  }

  private async attempt(owner: AbortController, next: number) {
    if (this.owner !== owner) return false;
    this.waiting = null;
    const signal = owner.signal;
    let stop!: () => void;
    const cancelled = new Promise<never>((_, reject) => {
      stop = () => reject(signal.reason);
      signal.addEventListener("abort", stop, { once: true });
    });
    const deadline = setTimeout(() => owner.abort(new DOMException("Reconnect timed out", "TimeoutError")), attemptTimeoutMs);
    try {
      const joined = await Promise.race([this.options.connect(signal), cancelled]);
      if (this.owner !== owner) return false;
      this.finish();
      return joined;
    } catch (error) {
      if (this.owner !== owner) return false;
      // A stalled foreground join must give the manual button back. A tab
      // that went offline or became hidden mid-join can resume on wake.
      if (next < delaysMs.length && (signal.aborted ? this.options.paused?.() : transientFailure(error))) {
        this.owner = new AbortController();
        this.schedule(this.owner, next);
      } else {
        this.finish();
        this.options.onFailure?.(error);
      }
      return false;
    } finally {
      clearTimeout(deadline);
      signal.removeEventListener("abort", stop);
    }
  }

  private finish() {
    this.owner = null;
    this.options.onPending?.(false);
  }
}
