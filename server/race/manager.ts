import {
  RACE_COLORS, RACE_HZ, RACE_LIMIT, RACE_MAX_LAPS,
  type RaceCommand, type RaceControl, type RaceDriver, type RaceEvent,
  type RaceFrame, type RacePhase, type RaceStyle,
} from "../../shared/race/contract";
import { signedSpeed, stopCar } from "../../shared/race/dynamics";
import { isTrackId } from "../../shared/race/route-catalog";
import {
  createRun, drive, lapState, raceDistance, recoverRun, settleRace, type Run,
} from "../../shared/race/progress";

const FRAME_INTERVAL = RACE_HZ / 20;
const LOBBY = 180 * RACE_HZ;
const COUNTDOWN = 3 * RACE_HZ;
const LAP_LIMIT = 360 * RACE_HZ;
const FINISH_WINDOW = 90 * RACE_HZ;
const RESULTS = 15 * RACE_HZ;
const INPUT_HOLD = Math.round(0.3 * RACE_HZ);
const INPUT_TIMEOUT = 60 * RACE_HZ;
const RESET_DELAY = 3 * RACE_HZ;
const milliseconds = (ticks: number) => Math.round(ticks * 1000 / RACE_HZ);
const LOBBY_ERRORS = {
  start: "Nejdřív musí všichni potvrdit připravenost.",
  track: "Někdo v závodě má starší verzi hry. Pro změnu tratě musí obnovit stránku nebo opustit závod.",
};

type Driver = Run & {
  id: string; slot: number; name: string; color: number; style: RaceStyle;
  supportsTracks: boolean;
  lastError: Partial<Record<keyof typeof LOBBY_ERRORS, number>>;
  ready: boolean; seq: number; input: RaceControl | null; lastInput: number;
  lastReset: number; place: number;
};

type Command = Exclude<RaceCommand, { type: "join" }>;
const justFinished = (driver: Driver): driver is Driver & { finishMs: number } =>
  driver.finishMs !== null && !driver.place;
const axis = (value: unknown) => value === 0 || value === 1 || value === -1;
function valid(payload: unknown, heat: number, lapRevision: number): payload is Command {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return false;
  const p = payload as Record<string, unknown>;
  if (p.heat !== heat) return false;
  switch (p.type) {
    case "drive":
      return typeof p.seq === "number" && Number.isInteger(p.seq) && p.seq >= 0 && p.seq <= 0x7fffffff &&
        axis(p.throttle) && axis(p.steer) && typeof p.brake === "boolean" && typeof p.boost === "boolean";
    case "choose":
      return typeof p.color === "number" && Number.isInteger(p.color) && p.color >= 0 &&
        p.color < RACE_COLORS.length && (p.style === "sport" || p.style === "stripe" || p.style === "club");
    case "ready":
      return p.lapRevision === lapRevision && typeof p.ready === "boolean";
    case "laps":
      return typeof p.laps === "number" && Number.isInteger(p.laps) && p.laps >= 1 && p.laps <= RACE_MAX_LAPS;
    case "track":
      return isTrackId(p.trackId);
    case "start":
      return p.lapRevision === lapRevision;
    case "leave":
    case "reset":
      return true;
    default:
      return false;
  }
}

function snapshot(d: Driver, rank: number, laps: number): RaceDriver {
  const { slot, name, color, style, ready, car, bestMs, finishMs, wrongWay } = d;
  const { x, z, yaw, vx, vz, steer, drifting, charge } = car;
  return {
    slot, name, color, style, ready, x, z, yaw, vx, vz, steer, drifting, charge,
    speed: signedSpeed(car), braking: car.braking, boosting: car.boostPower > 0, ...lapState(d, laps),
    wrongWay, rank, bestMs, finishMs,
  };
}

let nextHeat = 1;

/** One instance belongs to one room. No independent timer, transport or world. */
export class RaceManager {
  private drivers: Driver[] = [];
  private heat = 0;
  private tick = 0;
  private elapsed = 0;
  private deadline = 0;
  private laps = 3;
  private lapRevision = 1;
  private phase: RacePhase = "lobby";
  private dirty = false;
  private closed = false;
  private entrants = 0;
  private readonly finishers: NonNullable<RaceFrame["finishers"]> = [];

  constructor(
    private readonly send: (id: string, event: RaceEvent) => void,
    private readonly onReturn: (id: string, heat: number, reason: string) => void,
  ) {}

  has(id: string) {
    return this.drivers.some(d => d.id === id);
  }

  trackJoinError(supportsTracks = false): string | undefined {
    if (supportsTracks !== true && this.drivers[0]?.course.id)
      return "Tuto trať tvoje verze hry nepodporuje. Obnov stránku nebo počkej na původní Strahovský okruh.";
  }

  join(id: string, name: string, supportsTracks = false): boolean {
    if (this.closed || !id || this.has(id) || this.drivers.length >= RACE_LIMIT) return false;
    if ((this.drivers.length && this.phase !== "lobby") || this.trackJoinError(supportsTracks)) return false;
    if (!this.drivers.length) {
      this.heat = nextHeat++;
      this.phase = "lobby";
      this.tick = this.elapsed = 0;
      this.deadline = LOBBY;
      this.laps = 3;
      this.lapRevision = 1;
    }
    let slot = 0;
    while (this.drivers.some(d => d.slot === slot)) slot++;
    const driver: Driver = {
      ...createRun(slot, this.drivers[0]?.course.id), id, name, slot, color: slot, style: "sport", ready: false,
      supportsTracks: supportsTracks === true, lastError: {},
      seq: -1, input: null, lastInput: 0, lastReset: -Infinity, place: 0,
    };
    this.drivers = [...this.drivers, driver];
    this.dirty = this.drivers.length > 1;
    this.send(id, { type: "frame", you: slot, frame: this.frame() });
    return true;
  }

  private lobbyError(driver: Driver, type: keyof typeof LOBBY_ERRORS) {
    if (this.tick - (driver.lastError[type] ?? -Infinity) < RACE_HZ) return;
    driver.lastError[type] = this.tick;
    this.send(driver.id, { type: "error", reason: LOBBY_ERRORS[type] });
  }

  handle(id: string, payload: unknown) {
    const d = this.drivers.find(driver => driver.id === id);
    if (!d || !valid(payload, this.heat, this.lapRevision)) return;
    if (payload.type === "leave") {
      this.remove(d, "Odchod ze závodu.");
      return;
    }
    if (this.phase === "running" && d.finishMs === null) {
      if (payload.type === "drive" && payload.seq > d.seq) {
        const { seq, steer, throttle, brake, boost } = payload;
        d.seq = seq;
        d.lastInput = this.tick;
        if (d.input) {
          d.input.steer = steer;
          d.input.throttle = throttle;
          d.input.brake = brake;
          d.input.boost = boost;
        } else d.input = { steer, throttle, brake, boost };
      } else if (payload.type === "reset" && this.tick - d.lastReset >= RESET_DELAY) {
        if (recoverRun(d, this.drivers)) {
          d.input = null;
          d.lastReset = this.tick;
        }
      }
      return;
    }
    if (this.phase !== "lobby") return;
    const host = this.drivers[0] === d;
    switch (payload.type) {
      case "choose":
        if (d.color === payload.color && d.style === payload.style) return;
        d.color = payload.color;
        d.style = payload.style;
        d.ready = false;
        break;
      case "laps":
      case "track":
        if (!host) return;
        if (payload.type === "track") {
          if (payload.trackId === d.course.id) return;
          if (payload.trackId !== 0 && this.drivers.some(driver => !driver.supportsTracks))
            return this.lobbyError(d, "track");
          for (const driver of this.drivers) Object.assign(driver, createRun(driver.slot, payload.trackId));
        } else {
          if (payload.laps === this.laps) return;
          this.laps = payload.laps;
        }
        // Other sockets may still have confirmations for the old settings in flight.
        this.lapRevision++;
        for (const driver of this.drivers) driver.ready = false;
        break;
      case "ready":
        if (d.ready === payload.ready) return;
        d.ready = payload.ready;
        break;
      case "start":
        if (!host) return;
        if (!this.drivers.every(driver => driver.ready)) return this.lobbyError(d, "start");
        this.entrants = this.drivers.length;
        this.phase = "countdown";
        this.deadline = this.tick + COUNTDOWN;
        break;
      default:
        return;
    }
    this.dirty = true;
  }

  drop(id: string) {
    const driver = this.drivers.find(d => d.id === id);
    if (driver) this.remove(driver);
  }

  private remove(driver: Driver, reason?: string) {
    if (!this.drivers.includes(driver)) return;
    // Replace the list before calling out. A synchronous drop must not skip
    // the next recipient or return the departing driver twice.
    this.drivers = this.drivers.filter(d => d !== driver);
    if (!this.drivers.length) this.finishers.length = this.entrants = 0;
    this.dirty = true;
    if (this.phase === "running" && this.drivers.length && this.drivers.every(d => d.finishMs !== null))
      this.results();
    if (reason) this.onReturn(driver.id, this.heat, reason);
  }

  private results() {
    this.phase = "results";
    this.deadline = this.tick + RESULTS;
    for (const d of this.drivers) stopCar(d.car);
  }

  private raceStep() {
    for (const d of this.drivers) {
      if (d.finishMs !== null) continue;
      const age = this.tick - d.lastInput;
      if (age >= INPUT_TIMEOUT) this.remove(d, "Ovládání závodu vypršelo.");
      else drive(d, age <= INPUT_HOLD ? d.input : null);
    }
    if (!this.drivers.length || this.phase !== "running") return;
    settleRace(this.drivers, ++this.elapsed, this.laps);
    // Compare the unrounded crossing times, including finishes in one tick.
    if (this.drivers.some(justFinished)) {
      const arrived = this.drivers.filter(justFinished);
      arrived.sort((a, b) => a.lapStartMs - b.lapStartMs || a.slot - b.slot);
      for (const d of arrived) {
        const { slot, name, color, finishMs } = d;
        d.place = this.finishers.length + 1;
        this.finishers.push({ slot, name, color, rank: d.place, finishMs });
      }
      this.deadline = Math.min(this.deadline, this.tick + FINISH_WINDOW);
    }
    if (this.tick >= this.deadline || this.drivers.every(d => d.finishMs !== null)) this.results();
  }

  step() {
    if (!this.drivers.length) return;
    this.tick++;
    if (this.phase === "running") this.raceStep();
    else if (this.tick >= this.deadline) {
      if (this.phase === "countdown") {
        this.phase = "running";
        this.deadline = this.tick + this.laps * LAP_LIMIT;
        for (const d of this.drivers) d.lastInput = this.tick;
      } else {
        const reason = this.phase === "lobby" ? "Čas na přípravu vypršel." : "Závod skončil.";
        for (const d of this.drivers) this.remove(d, reason);
        return;
      }
    }
    if (!this.drivers.length || this.tick % FRAME_INTERVAL || (this.phase === "lobby" && !this.dirty)) return;
    this.dirty = false;
    const frame = this.frame();
    for (const d of this.drivers) {
      if (this.drivers.includes(d)) this.send(d.id, { type: "frame", you: d.slot, frame });
    }
  }

  private frame(): RaceFrame {
    const remaining = this.deadline - this.tick;
    let rank = this.finishers.length;
    const ordered = this.drivers.slice().sort((a, b) => {
      if (a.place || b.place) return (a.place || Infinity) - (b.place || Infinity);
      return raceDistance(b) - raceDistance(a) || a.slot - b.slot;
    });
    const frame: RaceFrame = {
      heat: this.heat, tick: this.tick, phase: this.phase, host: this.drivers[0].slot, laps: this.laps,
      trackId: this.drivers[0].course.id, entrants: this.entrants || this.drivers.length,
      countdown: this.phase === "countdown" ? Math.ceil(remaining / RACE_HZ) : 0,
      elapsedMs: milliseconds(this.elapsed), remainingMs: milliseconds(remaining),
      drivers: ordered.map(d => snapshot(d, d.place || ++rank, this.laps)),
    };
    if (this.phase === "lobby") frame.lapRevision = this.lapRevision;
    // Departed cars leave the live simulation, but their results stand.
    if (this.phase === "results") frame.finishers = this.finishers.map(row => ({ ...row }));
    return frame;
  }

  dispose() {
    this.closed = true;
    this.drivers = [];
    this.finishers.length = this.entrants = 0;
  }
}
