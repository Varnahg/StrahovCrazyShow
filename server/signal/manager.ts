import { SIGNAL_HZ, SIGNAL_LIMIT, SIGNAL_PAGES, type SignalCommand, type SignalEvent,
  type SignalFrame, type SignalPhase, type SignalPlayer } from "../../shared/signal/contract";
import { SIGNAL_MAPS, signalMap, type SignalMap } from "../../shared/signal/maps";
import type { Activity } from "../minigames";
import { SignalHunt, type Seeker } from "./hunt";

type Member = Seeker & { id: string; seq: number };
type Command = Exclude<SignalCommand, { type: "join" }>;
const axis = (v: unknown) => v === 0 || v === 1 || v === -1;
const index = (v: unknown, limit: number) => typeof v === "number" && Number.isInteger(v) && v >= 0 && v < limit;
const PUBLISH = SIGNAL_HZ / 20;
const LOBBY = 180 * SIGNAL_HZ;
const RESULTS = 90 * SIGNAL_HZ;
let nextHeat = 1;

function valid(value: unknown, heat: number): value is Command {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const command = value as Record<string, unknown>;
  if (command.heat !== heat) return false;
  // A move cannot also supply server state, a target position or a random seed.
  for (const key in command) {
    if (key === "type" || key === "heat") continue;
    if (command.type === "pickup" && key === "note") continue;
    if (command.type === "map" && key === "mapIndex") continue;
    if (command.type === "move" && (key === "seq" || key === "forward" || key === "right" ||
      key === "sprint" || key === "light" || key === "yaw" || key === "pitch")) continue;
    return false;
  }
  switch (command.type) {
    case "map": return index(command.mapIndex, SIGNAL_MAPS.length);
    case "pickup": return index(command.note, SIGNAL_PAGES);
    case "move":
      return index(command.seq, 0x80000000) && axis(command.forward) && axis(command.right) &&
        typeof command.sprint === "boolean" && typeof command.light === "boolean" &&
        typeof command.yaw === "number" && Math.abs(command.yaw) < 1e6 &&
        typeof command.pitch === "number" && Math.abs(command.pitch) <= Math.PI / 2;
    case "start": case "restart": case "leave": return true;
    default: return false;
  }
}

function spawn(map: SignalMap, slot: number, name: string): SignalPlayer {
  const { x, z, yaw } = map.spawns[slot];
  return { slot, name, x, z, yaw, pitch: 0, alive: true, light: true, stamina: 1, noise: 0 };
}

/** Entry, authentication and return to the campus belong to the owning room. */
export class SignalManager implements Activity {
  private members: Member[] = [];
  private heat = 0;
  private tick = 0;
  private elapsed = 0;
  private deadline = 0;
  private phase: SignalPhase = "lobby";
  private hunt!: SignalHunt;
  private announced = false;
  private dirty = false;
  private closed = false;

  constructor(
    private readonly send: (id: string, event: SignalEvent) => void,
    private readonly onReturn: (id: string, heat: number, reason: string) => void,
    private readonly nextSeed?: () => number,
  ) {}

  has(id: string) { return this.members.some(m => m.id === id); }

  private lobby(map: SignalMap) {
    this.heat = nextHeat++;
    this.phase = "lobby";
    this.announced = false;
    this.elapsed = this.tick = 0;
    this.deadline = LOBBY;
    this.selectMap(map);
  }

  private selectMap(map: SignalMap) {
    this.hunt = new SignalHunt(map, this.nextSeed?.());
    for (const m of this.members) {
      m.player = spawn(map, m.player.slot, m.player.name);
      m.input = undefined;
      m.seq = -1;
      m.lastInput = -Infinity;
      m.exhausted = false;
    }
    this.dirty = true;
  }

  join(id: string, name: string) {
    if (this.closed || !id || this.has(id) || this.members.length >= SIGNAL_LIMIT) return false;
    if (!this.members.length) this.lobby(signalMap(0));
    else if (this.phase !== "lobby") return false;
    let slot = 0;
    while (this.members.some(m => m.player.slot === slot)) slot++;
    this.members = [...this.members, {
      id, seq: -1, lastInput: -Infinity, exhausted: false, player: spawn(this.hunt.map, slot, name),
    }];
    this.dirty = this.members.length > 1;
    if (this.members.length === 1) this.announced = true;
    this.send(id, { type: "frame", you: slot, frame: this.frame() });
    return true;
  }

  handle(id: string, command: unknown) {
    const m = this.members.find(candidate => candidate.id === id);
    if (!m || !valid(command, this.heat)) return;
    if (command.type === "leave") {
      this.remove(m, "Návrat na Strahov.");
      return;
    }
    if (this.phase === "running") {
      if (!m.player.alive) return;
      if (command.type === "move" && command.seq > m.seq) {
        const { forward, right, yaw, pitch, sprint, light } = command;
        m.seq = command.seq;
        m.lastInput = this.tick;
        if (m.input) {
          m.input.forward = forward;
          m.input.right = right;
          m.input.sprint = sprint;
        } else m.input = { forward, right, sprint };
        // A pickup following a look update in the same tick sees that pose.
        m.player.yaw = yaw;
        m.player.pitch = pitch;
        m.player.light = light;
      } else if (command.type === "pickup" && this.hunt.pickup(m.player, command.note) && this.hunt.won)
        this.finish("won");
      return;
    }
    // Peers must see the result and the new lobby before a new run. An
    // eager host cannot advance both phases between two publications.
    if (m !== this.members[0] || !this.announced) return;
    if (this.phase === "lobby") {
      if (command.type === "map" && command.mapIndex !== this.hunt.map.id)
        this.selectMap(signalMap(command.mapIndex));
      if (command.type === "start") this.phase = "running";
    } else if (command.type === "restart") this.lobby(this.hunt.map);
  }

  private finish(phase: "won" | "lost") {
    this.phase = phase;
    this.announced = false;
    this.deadline = this.tick + RESULTS;
    this.dirty = true;
  }

  private remove(m: Member, reason?: string) {
    if (!this.members.includes(m)) return;
    this.members = this.members.filter(candidate => candidate !== m);
    this.dirty = true;
    if (this.phase === "running" && this.members.length && !this.members.some(other => other.player.alive))
      this.finish("lost");
    if (reason) this.onReturn(m.id, this.heat, reason);
  }

  drop(id: string) {
    const member = this.members.find(candidate => candidate.id === id);
    if (member) this.remove(member);
  }

  step() {
    if (!this.members.length) return;
    this.tick++;
    if (this.phase === "running") {
      this.hunt.step(this.members, this.tick, ++this.elapsed);
      if (!this.members.some(m => m.player.alive)) this.finish("lost");
    } else if (this.tick >= this.deadline) {
      const reason = this.phase === "lobby" ? "Čas na přípravu vypršel." : "Pátrání skončilo.";
      for (const m of this.members) this.remove(m, reason);
      return;
    }
    if (this.tick % PUBLISH || (this.phase !== "running" && !this.dirty)) return;
    this.dirty = false;
    const frame = this.frame();
    this.announced = true;
    for (const m of this.members)
      if (this.members.includes(m)) this.send(m.id, { type: "frame", you: m.player.slot, frame });
  }

  private frame(): SignalFrame {
    return {
      heat: this.heat, tick: this.tick, phase: this.phase, mapIndex: this.hunt.map.id,
      host: this.members[0].player.slot, elapsedMs: Math.round(this.elapsed * 1000 / SIGNAL_HZ),
      collected: this.hunt.collected, collector: { ...this.hunt.collector },
      players: this.members.map(({ player }) => {
        const snapshot = { ...player };
        if (this.phase === "running" && this.hunt.mustMove(player)) snapshot.mustMove = true;
        return snapshot;
      }),
    };
  }

  dispose() {
    this.closed = true;
    this.members = [];
  }
}
