import { randomBytes, randomUUID } from "node:crypto";
import { authorityTraceFields, isWireTraceId, wireNow } from "../shared/authority-trace";
import { createWireTraceWriter, observeServerWire } from "./wire-trace";
import { Server, Room, matchMaker, ServerError, ErrorCode, ClientState, type AuthContext, type Client } from "@colyseus/core";
import { WebSocketClient, WebSocketTransport } from "@colyseus/ws-transport";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { ChatRejected, Community } from "./community";
import { configureGateway, isAccountPath, reply } from "./accounts/gateway";
import type { Account, Checkpoint, Login } from "./accounts/database";
import { createPublicPresenceHandler } from "./public-presence";
import { createOptionalCrazyTypkaService, attachCrazyTypkaHttpRoute } from "./crazy-typka";
import { createOptionalChatMonitor } from "./chat-monitor";
import {
  consumeRate,
  expireSessions,
  pruneRateWindows,
  SESSION_RECONNECT_TTL_MS,
  SESSION_ISSUE_WINDOW_MS,
  MAX_SESSION_ISSUE_ADDRESSES,
} from "./session-lifecycle";
import { sanitizeProfile, cleanText } from "../shared/profile";
import { initPhysics, Simulation } from "../shared/simulation";
import { atRaceEntry } from "../shared/race/entry";
import { Minigames } from "./minigames";
import { RaceManager } from "./race/manager";
import { SignalManager } from "./signal/manager";
import {
  CAD_DOOR_DEFINITIONS,
  CAD_DOOR_DEFINITION_HASH,
} from "../shared/cad-buildings";
import { ServerDoorInteractions } from "./door-interactions";
import { SPAWN } from "../shared/world";
import { groundHeight } from "../shared/terrain";
import { vehicleExitAllowed } from "../shared/vehicle";
import { FleetPublisher } from "./vehicle-replication";
import { makeDemoEvents, dateKey } from "../shared/events";
import type { ChatSendResult, Player, Profile } from "../shared/types";
import { getWeather } from "./weather";
import { createLocalBenchmarkHandler } from "./local-benchmarks";
import { createSessionDiagnosticsHandler } from "./session-diagnostics";
import { createFeedbackService } from "./feedback";
import {
  ObservedWebSocketTransport,
  ProductionCommunication,
  type AuthOutcome,
  type GameMessage,
} from "./production-communication";
import {
  createServerReadiness,
  createStaticClientHandler,
  readServerConfig,
} from "./runtime";
import { respawnServerPlayer, synchronizePlayer } from "./respawn";
import { OwnerAuthorityWindow } from "./authority-flow";
import { MotionEncoder } from "../shared/motion-codec";
import {
  TimelineInputQueue,
  TimelineSimulationClock,
} from "../shared/input-timeline";
import {
  NetworkClockTiming,
  networkProbeNonce,
  networkProbeReply,
} from "../shared/network-diagnostics";
import {
  PROTOCOL_VERSION,
  resyncRequestMatchesEpoch,
  SIM_HZ,
  type ActorState,
  type Authority,
  type MotionPacket,
} from "../shared/netcode";
const config = readServerConfig();
const production = process.env.STRAHOV_COMMUNICATION_LOG === "1"
  ? new ProductionCommunication(process.env.STRAHOV_LOG_REVISION)
  : undefined;
production?.start();
const store = new Community();
let activeRoom: StrahovRoom | undefined;
let { mode: authMode, gateway } = await configureGateway(config.host, (id, profile) => {
  if (store.knownNames.has(id)) store.knownNames.set(id, profile.nickname);
  activeRoom?.updateAccountProfile(id, profile);
});
if (gateway) {
  try { store.restoreRelationships(await gateway.database.run("relationships")); }
  catch {
    await gateway.database.close();
    gateway = undefined;
    authMode = "closed";
    reportAccountFailure();
  }
}
const accounts = gateway?.database;
const authorityTraceRun = process.env.STRAHOV_AUTHORITY_TRACE === "1" &&
  ["127.0.0.1", "::1"].includes(config.host) ? randomBytes(8).toString("hex") : undefined;
let authorityTraceSequence = 0;
const wireTrace = authorityTraceRun && process.env.STRAHOV_WIRE_TRACE_FILE
  ? createWireTraceWriter(process.env.STRAHOV_WIRE_TRACE_FILE, "server") : undefined;
let wireConnection = 0;
const staticClient = config.staticDir
  ? await createStaticClientHandler(config.staticDir)
  : undefined;
const readiness = createServerReadiness();
const sessions = new Map<
  string,
  { id: string; profile: Profile; expires: number; savedState?: ActorState }
>();
const issueRates = new Map<string, number[]>();
let worldId = "";
let singletonRoomId: string | undefined;
const publicPresence = createPublicPresenceHandler(() => store.players.size + (activeRoom?.minigames.size ?? 0));
await initPhysics();
class StrahovRoom extends Room {
  readonly minigames = new Minigames<Client>();
  private race?: RaceManager;
  private signal?: SignalManager;
  autoDispose = false;
  // Inputs arrive in 30 packets/s; this cap also bounds otherwise unknown messages.
  maxMessagesPerSecond = 150;
  motionEncoder = new MotionEncoder();
  private readonly fleet = new FleetPublisher();
  sim = new Simulation();
  inputQueues = new Map<string, TimelineInputQueue>();
  connections = new Map<string, Client>();
  simulationClock = new TimelineSimulationClock(Date.now());
  nextInputEpoch = 0;
  networkClockTiming = new NetworkClockTiming();
  lastSimulationTime = performance.now();
  motionAccumulator = 0;
  day = dateKey(Date.now());
  get carPosition() {
    const p = this.sim.car.position;
    return { x: p.x, y: p.y + 0.8, z: p.z };
  }
  get carYaw() {
    const q = this.sim.car.rotation;
    return Math.atan2(
      2 * (q.w * q.y + q.x * q.z),
      1 - 2 * (q.y * q.y + q.x * q.x),
    );
  }
  private publishCar(car: Simulation["car"]) {
    if (car !== this.sim.car) {
      this.fleet.changed(car);
      return;
    }
    this.broadcast("car", {
      ...this.carPosition,
      yaw: this.carYaw,
      parked: car.parked,
      state: car.capture(),
    }, { except: this.minigames.absent });
  }
  emoteExpiry = new Map<string, number>();
  private readonly accountCheckpoints = new Map<string, Checkpoint>();
  private socialWrites = Promise.resolve();
  private checkpointWrite: Promise<void> | undefined;
  doorInteractions!: ServerDoorInteractions<Client>;

  private onGameMessage<T = any>(message: GameMessage, handle: (client: Client, value: T) => void) {
    this.onMessage<T>(message, (client, value) => {
      if (this.minigames?.has(client.auth.id)) return;
      production?.received(message);
      handle(client, value);
    });
  }

  private handleActivity(kind: "race" | "signal", client: Client, payload: unknown) {
    const id = client.auth.id;
    if (this.connections.get(id) !== client) return;
    if (this.minigames.has(id)) {
      // An activity must never see another channel's commands, even when heat IDs coincide.
      if (this[kind]?.has(id)) this.minigames.handle(id, client, payload);
      return;
    }
    if (!payload || typeof payload !== "object" || !("type" in payload) ||
        payload.type !== "join" || !store.rate(id, kind + "-join", 3, 3000)) return;
    const player = store.players.get(id), actor = this.sim.actors.get(id);
    if (!player || !actor || actor.vehicle || !actor.grounded ||
        (kind === "race" && !atRaceEntry(actor.position, this.sim.surfaceHeight(actor.position.x, actor.position.z)))) {
      client.send(kind, { type: "error", reason: kind === "race"
        ? "Přijď pěšky k závodní bráně na centrálním parkovišti."
        : "Do noční hry se můžeš připojit pěšky ze země." });
      return;
    }
    const leave = (who: string, heat: number, reason: string) => this.returnFromActivity(kind, who, heat, reason);
    const activity = kind === "race"
      ? this.race ??= new RaceManager((who, event) => this.connections.get(who)?.send("race", event), leave)
      : this.signal ??= new SignalManager((who, event) => this.connections.get(who)?.send("signal", event), leave);
    const supportsTracks = kind === "race" && "tracks" in payload && payload.tracks === true;
    if (!this.minigames.enter(client, activity, player, actor.capture(), supportsTracks)) {
      client.send(kind, { type: "error", reason: kind === "race"
        ? this.race?.trackJoinError(supportsTracks) ?? "Závod už běží nebo je obsazený. Zkus další rozjížďku."
        : "Strahov po půlnoci už probíhá nebo je plno. Zkus to po skončení kola." });
      return;
    }
    this.captureCheckpoint(id);
    this.doorInteractions.forgetActor(id);
    this.emoteExpiry.delete(id);
    this.inputQueues.delete(id);
    this.sim.remove(id);
    store.players.delete(id);
    this.broadcastPresence();
    this.syncSocial();
  }

  private returnFromActivity(kind: "race" | "signal", id: string, heat: number, reason: string) {
    const client = this.connections.get(id);
    if (!client) return;
    const visit = this.minigames.take(id, client);
    if (!visit) return;
    const { returnState, player } = visit;
    const actor = this.sim.add(id);
    const safe = this.sim.safeWalkingPosition(actor, returnState.position);
    if (safe) actor.resetOnFoot(safe, returnState.yaw);
    else this.sim.respawnActor(id);
    const queue = new TimelineInputQueue(++this.nextInputEpoch, this.simulationClock.tick);
    this.inputQueues.set(id, queue);
    player.emote = "";
    synchronizePlayer(player, actor, queue.ack);
    store.players.set(id, player);
    // The client retires the race view first. Doors must precede the new
    // authority epoch and the next motion delta needs a complete baseline.
    client.send(kind, { type: "left", heat, reason });
    this.sendWorldState(client);
    client.send("events", store.events);
    client.send("activity", store.activity);
    this.sendAuthority(client, true, "client-request");
    this.sendMotionKeyframe(client);
    this.broadcastPresence();
    this.syncSocial();
  }

  onCreate() {
    if (singletonRoomId)
      throw new Error(
        "Demo používá jediný společný svět. Připoj se k existující instanci.",
      );
    singletonRoomId = this.roomId;
    activeRoom = this;
    for (const kind of ["race", "signal"] as const)
      this.onMessage<unknown>(kind, (client, payload) => this.handleActivity(kind, client, payload));
    this.doorInteractions = new ServerDoorInteractions(
      this.sim,
      CAD_DOOR_DEFINITIONS,
      { worldEpoch: this.roomId, definitionHash: CAD_DOOR_DEFINITION_HASH },
      {
        isCurrentConnection: (client, id) =>
          this.connections.get(id) === client && this.inputQueues.has(id),
        sendResult: (client, result) => client.send("doorResult", result),
        broadcastDelta: (delta) => this.broadcast("doorDelta", delta, { except: this.minigames.absent }),
      },
    );
    const receiveInputs = (c: Client, raws: unknown[]) => {
      const marker = wireTrace && raws[0] && typeof raws[0] === "object" && "wireTraceId" in raws[0]
        ? raws[0].wireTraceId : undefined;
      const traceId = isWireTraceId(marker) && marker.startsWith("stx-i-") ? marker : undefined;
      if (!store.rate(c.auth.id, "input-packet", 90, 1000)) {
        production?.inputRateDrop();
        if (traceId) wireTrace?.record("server-input-rate-drop", { traceId });
        return;
      }
      const queue = this.inputQueues.get(c.auth.id);
      if (!queue) return;
      const receivedAt = performance.now();
      if (traceId) wireTrace?.record("server-input-batch-received", {
        traceId, tick: this.simulationClock.tick, count: raws.length,
      }, performance.timeOrigin + receivedAt);
      // V11 rejects expired/malformed/foreign-epoch commands. A hole is a
      // neutral future tick, never a reason to replay old time or reset a peer.
      for (const raw of raws.slice(0, 8)) {
        const result = queue.push(raw, receivedAt);
        production?.input(result);
        if (traceId) {
          const input = raw && typeof raw === "object" ? raw as { inputEpoch?: unknown; seq?: unknown } : undefined;
          wireTrace?.record("server-input-queued", {
            traceId, tick: this.simulationClock.tick, result,
            inputEpoch: Number.isSafeInteger(input?.inputEpoch) ? input?.inputEpoch : undefined,
            inputSeq: Number.isSafeInteger(input?.seq) ? input?.seq : undefined,
            queueDepth: queue.diagnostics(receivedAt).depth,
          });
        }
      }
    };
    this.onGameMessage("input", (c, raw) => receiveInputs(c, [raw]));
    this.onGameMessage("authorityProgress", (c, raw: unknown) => {
      if (this.connections.get(c.auth.id) === c) c.userData?.ownerAuthorityWindow?.acknowledge(raw);
    });
    this.onGameMessage("inputs", (c, raw) => {
      if (Array.isArray(raw)) receiveInputs(c, raw);
    });
    this.onGameMessage("doorRequest", (c, raw: unknown) => {
      this.doorInteractions.receive(c, c.auth.id, raw);
    });
    const recoverInputEpoch = (c: Client, raw: unknown, rateKey: string) => {
      const queue = this.inputQueues.get(c.auth.id);
      wireTrace?.record("server-recovery-request", { action: rateKey, tick: this.simulationClock.tick, inputEpoch: queue?.frontier().inputEpoch });
      if (
        this.connections.get(c.auth.id) !== c ||
        !queue ||
        !resyncRequestMatchesEpoch(raw, queue.frontier().inputEpoch) ||
        !store.rate(c.auth.id, rateKey, 2, 1000)
      )
        return;
      // A delayed retry must not clear new input or force another client rebase.
      this.resetInputEpoch(c.auth.id, queue);
      this.sendAuthority(c, true, "client-request");
    };
    this.onGameMessage("doorResync", (c, raw: unknown) =>
      recoverInputEpoch(c, raw, "door-resync"),
    );
    this.onGameMessage("resync", (c, raw: unknown) =>
      recoverInputEpoch(c, raw, "resync"),
    );
    this.onGameMessage("networkProbe", (c, raw: unknown) => {
      const nonce = networkProbeNonce(raw);
      if (
        nonce === null ||
        this.connections.get(c.auth.id) !== c ||
        !this.inputQueues.has(c.auth.id) ||
        !store.rate(c.auth.id, "network-probe", 1, 1000)
      )
        return;
      const reply = networkProbeReply(
        nonce,
        this.simulationClock.tick,
        Date.now(),
      );
      if (reply) {
        c.send("networkProbe", reply);
        production?.probeReply();
        const probe = raw as { playback?: unknown; joinTiming?: unknown; frameGaps?: unknown };
        production?.playback(c.ref, reply.serverTick, probe.playback, probe.joinTiming, probe.frameGaps);
      }
    });
    this.onGameMessage("motionResync", (c) => {
      if (store.rate(c.auth.id, "motion-resync", 2, 1000))
        this.sendMotionKeyframe(c);
    });
    this.onGameMessage("profile", (c, p) =>
      this.safe(c, () => {
        if (accounts) return;
        if (!store.rate(c.auth.id, "profile", 5, 1000)) return;
        const profile = sanitizeProfile(p);
        if (
          JSON.stringify(sessions.get(c.auth.token)!.profile) ===
          JSON.stringify(profile)
        )
          return;
        Object.assign(store.players.get(c.auth.id)!, profile);
        sessions.get(c.auth.token)!.profile = profile;
        this.broadcastPresence();
      }),
    );
    this.onGameMessage("chat", (c, data) => this.receiveChat(c, data));
    this.onGameMessage("contact", (c, d) =>
      this.safe(c, () => {
        const to = cleanText(d?.to, 80);
        if (accounts) {
          this.changeSocial(c, to, async () => {
            const accept = d?.accept === true;
            const change = store.prepareContact(c.auth.id, to, accept);
            if (!change) return;
            if (accept) this.rememberContactNames(c.auth.id, to);
            if (accept && !(await accounts.run("contact", c.auth.id, to))) return;
            change();
            this.syncSocial([c.auth.id, to]);
          });
          return;
        }
        if (store.contact(c.auth.id, to, d?.accept === true))
          this.syncSocial([c.auth.id, to]);
      }),
    );
    this.onGameMessage("decline", (c, d) =>
      this.safe(c, () => {
        if (accounts) {
          const to = cleanText(d?.to, 80);
          this.changeSocial(c, to, () => {
            if (store.decline(c.auth.id, to)) this.syncSocial([c.auth.id]);
          });
          return;
        }
        if (store.decline(c.auth.id, cleanText(d?.to, 80)))
          this.syncSocial([c.auth.id]);
      }),
    );
    this.onGameMessage("block", (c, d) =>
      this.safe(c, () => {
        const to = cleanText(d?.to, 80);
        if (accounts) {
          this.changeSocial(c, to, async () => {
            const enabled = d?.enabled !== false;
            const change = store.prepareBlock(c.auth.id, to, enabled);
            if (!change) return;
            if (enabled) this.rememberContactNames(c.auth.id, to);
            await accounts.run("block", c.auth.id, to, enabled);
            change();
            this.syncSocial([c.auth.id, to]);
          });
          return;
        }
        if (store.block(c.auth.id, to, d?.enabled !== false))
          this.syncSocial([c.auth.id, to]);
      }),
    );
    this.onGameMessage("attend", (c, d) =>
      this.safe(c, () => {
        if (
          store.attend(
            c.auth.id,
            cleanText(d?.eventId, 80),
            d?.enabled === true,
            d?.company === true,
          )
        )
          this.syncSocial();
      }),
    );
    this.onGameMessage("saveEvent", (c, d) =>
      this.safe(c, () => {
        if (store.saveEventChange(c.auth.id, d).changed)
          this.broadcast("events", store.events, { except: this.minigames.absent });
      }),
    );
    this.onGameMessage("cancelEvent", (c, d) =>
      this.safe(c, () => {
        if (store.cancelEvent(c.auth.id, cleanText(d?.id, 80)))
          this.broadcast("events", store.events, { except: this.minigames.absent });
      }),
    );
    this.onGameMessage("emote", (c, d) => {
      if (!store.rate(c.auth.id, "emote", 5, 10000)) return;
      const p = store.players.get(c.auth.id)!;
      p.emote = ["👋", "❤️", "🎉", "👍"].includes(d) ? d : "👋";
      this.emoteExpiry.set(p.id, Date.now() + 3500);
      this.broadcast("emote", { id: p.id, emote: p.emote }, { except: this.minigames.absent });
    });
    this.onGameMessage("vehicle", (c) =>
      this.safe(c, () => {
        const p = store.players.get(c.auth.id)!,
          a = this.sim.actors.get(p.id)!;
        const queue = this.inputQueues.get(p.id);
        if (!queue) return;
        if (!a.vehicle && p.zone !== "outside")
          throw new Error("Auto je dostupné pouze venku.");
        const car = a.vehicle ? a.car : this.sim.nearestCar(a.position);
        if (!car) throw new Error("Dojdi k autu.");
        if (a.vehicle) {
          if (!vehicleExitAllowed(car.exitSpeed))
            throw new Error("Nejdřív zastav auto.");
          const exit = this.sim.exitPosition(a);
          if (!exit)
            throw new Error("Vedle auta není bezpečné místo k vystoupení.");
          a.setVehicle(false);
          a.setPosition(exit);
        } else {
          if (car.driverId !== null || !car.parked)
            throw new Error("Auto právě používá jiný hráč.");
          a.setVehicle(true, car.id);
        }
        // A vehicle boolean alone cannot distinguish two rapid consecutive
        // entries. Retire queued and in-flight inputs of the previous owner.
        this.resetInputEpoch(p.id, queue);
        synchronizePlayer(p,a,queue.ack);
        this.publishCar(car);
        this.sendAuthority(c);
        this.broadcastPresence();
      }),
    );
    this.onGameMessage("respawn", (c) =>
      this.safe(c, () => {
        const player = store.players.get(c.auth.id),
          queue = this.inputQueues.get(c.auth.id);
        if (!player || !queue) return;
        const recovery = respawnServerPlayer(this.sim, player, queue, {
          inputEpoch: ++this.nextInputEpoch,
          tick: this.simulationClock.tick,
          time: this.simulationClock.time,
        });
        if (!recovery) {
          c.send("respawn-unavailable", {});
          return;
        }
        recovery.authority.resyncReason = "respawn";
        recovery.authority.network = this.captureNetworkDiagnostics(queue);
        recovery.authority.doorRevision = this.doorInteractions.revision;
        recovery.authority.doorWorldEpoch =
          this.doorInteractions.identity.worldEpoch;
        // Send immediately, even if the next motion tick has not occurred.
        this.sendDoorSnapshot(c);
        c.send("authoritative", recovery.authority);
        c.userData?.ownerAuthorityWindow?.sent("barrier", recovery.authority.inputEpoch, recovery.authority.tick,
          recovery.authority.doorWorldEpoch, recovery.authority.doorRevision);
        production?.authority("respawn");
        if (recovery.carRecovered && recovery.authority.state.vehicleState) {
          const restored = this.sim.cars.get(recovery.authority.state.vehicleState.id);
          if (restored) this.publishCar(restored);
        }
        this.broadcastPresence();
      }),
    );
    this.onGameMessage("find", (c, d) =>
      this.safe(c, () => {
        const result = store.findChange(c.auth.id, Number(d));
        if (result.completed) this.award("Průzkumník kopce");
        if (result.changed) this.broadcast("activity", store.activity, { except: this.minigames.absent });
      }),
    );
    this.onGameMessage("quizStart", (c, d) =>
      this.safe(c, () => {
        if (store.startQuiz(c.auth.id, d))
          this.broadcast("activity", store.activity, { except: this.minigames.absent });
      }),
    );
    this.onGameMessage("quizAnswer", (c, d) =>
      this.safe(c, () => {
        if (store.answer(c.auth.id, Number(d)))
          this.broadcast("activity", store.activity, { except: this.minigames.absent });
      }),
    );
    this.setSimulationInterval(() => {
      const now = performance.now(),
        elapsed = (now - this.lastSimulationTime) / 1000;
      this.lastSimulationTime = now;
      for (const [id, until] of this.emoteExpiry)
        if (Date.now() >= until) {
          this.emoteExpiry.delete(id);
          const p = store.players.get(id);
          if (p) {
            p.emote = "";
            this.broadcast("emote", { id, emote: "" }, { except: this.minigames.absent });
          }
        }
      const result = this.simulationClock.advance(
        elapsed,
        (dt, tick, time) => {
          for (const [id, a] of this.sim.actors) {
            const queue = this.inputQueues.get(id)!,
              step = queue.consume(tick, {
                vehicle: a.vehicle,
                yaw: a.yaw,
              });
            if (wireTrace) wireTrace.record("server-input-consumed", {
              tick, inputEpoch: step.input.inputEpoch, inputSeq: step.input.seq, source: step.source,
            });
            a.step(step.input, dt);
            store.players.get(id)!.ack = queue.ack;
          }
          this.doorInteractions.flush(tick, now);
          this.sim.tick(time);
          if (this.minigames.size) this.minigames.step();
        },
        (plan) => {
          if (plan.dropped > 0)
            for (const queue of this.inputQueues.values())
              queue.discardPending();
        },
      );
      for (const [id, a] of this.sim.actors) {
        const p = store.players.get(id)!;
        synchronizePlayer(p, a);
      }
      if (store.tick()) {
        this.broadcast("activity", store.activity, { except: this.minigames.absent });
        if (!store.activity.quiz.running) this.award("Kvízový nadšenec");
      }
      if (result.dropped > 0)
        for (const [id, queue] of this.inputQueues)
          this.resetInputEpoch(id, queue);
      // The room advances all drivers together. During catch-up publish only
      // the last complete route sample, never the positions of their blockers.
      if (result.steps > 0 && this.inputQueues.size) {
        const traffic = this.sim.roadTraffic.takePacket();
        if (traffic) this.broadcast("traffic", traffic, { except: this.minigames.absent });
      }
      this.networkClockTiming.record({
        elapsedMs: elapsed * 1000,
        cpuMs: performance.now() - now,
        steps: result.steps,
        droppedMs: result.dropped * 1000,
        accumulatorMs: Math.max(0, this.simulationClock.accumulator * 1000),
      });
      this.motionAccumulator += elapsed;
      if (this.motionAccumulator >= 1 / 20) {
        this.motionAccumulator %= 1 / 20;
        wireTrace?.record("server-simulation-sample", {
          tick: this.simulationClock.tick, elapsedMs: elapsed * 1000, steps: result.steps,
          droppedMs: result.dropped * 1000, cpuMs: performance.now() - now,
        });
        if (this.inputQueues.size) {
          production?.motionBroadcast(this.inputQueues.size);
          wireTrace?.record("server-motion-broadcast", { tick: this.simulationClock.tick, connections: this.clients.length });
          this.broadcast(
            "motion",
            this.motionEncoder.encode(this.captureMotion()),
            { except: this.minigames.absent },
          );
        }
        for (const c of this.clients)
          this.sendAuthority(
            c,
            result.dropped > 0,
            result.dropped > 0 ? "server-clock-drop" : undefined,
          );
      }
      production?.simulation(
        this.simulationClock.tick, result.steps, elapsed * 1000,
        performance.now() - now, result.dropped * 1000,
      );
    }, 1000 / SIM_HZ);
    this.clock.setInterval(() => {
      const key = dateKey(Date.now());
      if (key !== this.day) {
        this.day = key;
        store.events = [
          ...makeDemoEvents(),
          ...store.events.filter(
            (e) => e.owner && e.endsAt > Date.now() - 86400000,
          ),
        ];
        this.broadcast("events", store.events, { except: this.minigames.absent });
        if (store.pruneAttendance()) this.syncSocial();
      }
      const changes = store.forgetIdentities(
        expireSessions(sessions, this.connections),
        Boolean(accounts),
      );
      if (changes.social) this.syncSocial();
      if (changes.activity) this.broadcast("activity", store.activity, { except: this.minigames.absent });
      store.pruneChatOrigins();
      pruneRateWindows(issueRates, SESSION_ISSUE_WINDOW_MS);
      void gateway?.prune().catch(reportAccountFailure);
    }, 30000);
    if (gateway) {
      this.clock.setInterval(() => {
        for (const [id, client] of this.connections) {
          if (client.auth.login?.expires <= Date.now()) this.kickClient(client.sessionId, 4401);
          else this.captureCheckpoint(id);
        }
      }, 1000);
      this.clock.setInterval(() => {
        if (this.checkpointWrite) return;
        void this.saveCheckpoints();
      }, 15000);
    }
  }
  static async onAuth(_token: string, options: any, context: AuthContext) {
    const started = production ? performance.now() : 0;
    let outcome: AuthOutcome = "error";
    try {
      if (authMode !== "local") {
        if (!gateway || !gateway.validMatchmakingOrigin(context.headers) || options?.protocol !== PROTOCOL_VERSION) {
          outcome = "denied";
          throw new ServerError(ErrorCode.AUTH_FAILED, "login-required");
        }
        const login = await gateway.session(context.headers);
        if (login && activeRoom?.connections.has(login.id)) {
          outcome = "denied";
          throw new ServerError(ErrorCode.AUTH_FAILED, "account-already-playing");
        }
        if (!login || !gateway.reserve(options?.ticket, login)) {
          outcome = "denied";
          throw new ServerError(ErrorCode.AUTH_FAILED, "login-required");
        }
      }
      outcome = "allowed";
      // Returning true leaves authData empty so the instance validates at consumption.
      return true;
    } finally {
      production?.gameAuthorization("matchmakingAuthorization", outcome, performance.now() - started);
    }
  }
  async onAuth(_c: Client, options: any, context: AuthContext) {
    const started = production ? performance.now() : 0;
    let outcome: AuthOutcome = "error";
    try {
      if (options?.protocol !== PROTOCOL_VERSION) {
        outcome = "denied";
        throw new Error("Herní protokol se změnil. Obnov stránku.");
      }
      if (gateway && accounts && gateway.sameOrigin(context.headers)) {
        const login = await gateway.session(context.headers);
        if (login && gateway.consume(options?.ticket, login) && !this.connections.has(login.id)) {
          const account = await accounts.run("account", login.id);
          if (account?.profile && gateway.live(login)) {
            outcome = "allowed";
            return { id: account.id, profile: account.profile, account, login };
          }
        }
      }
      if (authMode !== "local") {
        outcome = "denied";
        throw new Error("login-required");
      }
      const token = typeof options?.token === "string" ? options.token : "";
      const s = sessions.get(token);
      if (!s || s.expires < Date.now() || this.connections.has(s.id)) {
        outcome = "denied";
        throw new Error("Platná multiplayerová relace je vyžadována.");
      }
      outcome = "allowed";
      return { ...s, token };
    } finally {
      production?.gameAuthorization("authorization", outcome, performance.now() - started);
    }
  }
  onJoin(client: Client, options?: { authorityFlow?: unknown }) {
    const login: Login | undefined = client.auth?.login;
    const account: Account | undefined = client.auth.account;
    if (login && !gateway?.live(login))
      throw new Error("login-required");
    if (this.connections.has(client.auth.id)) throw new Error("account-already-playing");
    if (options?.authorityFlow === 1) {
      client.userData = { ...client.userData, ownerAuthorityWindow: new OwnerAuthorityWindow() };
    }
    if (wireTrace) observeServerWire(client as unknown as Parameters<typeof observeServerWire>[0], ++wireConnection, wireTrace);
    const s = client.auth,
      n = this.clients.length - 1;
    this.connections.set(s.id, client);
    const actor = this.sim.add(s.id, {
      ...SPAWN,
      x: SPAWN.x + (n % 8) * 1.8,
      z: SPAWN.z - Math.floor(n / 8) * 2,
      y:
        groundHeight(SPAWN.x + (n % 8) * 1.8, SPAWN.z - Math.floor(n / 8) * 2) +
        1,
    });
    const saved = sessions.get(s.token)?.savedState;
    if (saved) actor.restore(saved);
    if (account?.checkpoint) {
      const { position, yaw } = account.checkpoint;
      const safe = Number.isFinite(yaw) && this.sim.safeWalkingPosition(actor, position);
      if (safe) actor.resetOnFoot(safe, yaw);
    }
    if (account) {
      sessions.set(login!.hash, { id: s.id, profile: s.profile, expires: Date.now() + SESSION_RECONNECT_TTL_MS });
    }
    this.inputQueues.set(
      s.id,
      new TimelineInputQueue(++this.nextInputEpoch, this.simulationClock.tick),
    );
    const p: Player = {
      ...s.profile,
      ...actor.position,
      id: s.id,
      yaw: 0,
      emote: "",
      vehicle: false,
      speed: 0,
      ack: 0,
      zone: "outside",
    };
    synchronizePlayer(p, actor);
    store.players.set(p.id, p);
    this.sendDoorSnapshot(client);
    client.send("welcome", {
      id: p.id,
      playerChatVersion: 1,
      players: [...store.players.values()],
      events: store.events,
      activity: store.activity,
      ...(account ? { rewards: account.rewards } : {}),
    });
    this.sendWorldState(client);
    this.broadcastPresence();
    this.syncSocial();
    this.sendAuthority(client, true, "join");
    this.sendMotionKeyframe(client);
    production?.playerJoin(client.ref);
  }
  private sendWorldState(client: Client) {
    client.send("car", {
      ...this.carPosition,
      yaw: this.carYaw,
      parked: this.sim.car.parked,
      state: this.sim.car.capture(),
    });
  }
  onLeave(client: Client, code?: number) {
    const id = client.auth?.id,
      a = this.sim.actors.get(id);
    if (this.connections.get(id) !== client) return;
    const visit = this.minigames.take(id, client, true);
    production?.playerLeave(client.ref, code);
    const login: Login | undefined = client.auth.login;
    if (login) {
      this.captureCheckpoint(id);
      void this.saveCheckpoints();
      const tracked = sessions.get(login.hash);
      if (tracked) tracked.expires = Date.now() + SESSION_RECONNECT_TTL_MS;
    }
    const session = sessions.get(client.auth.token);
    if (session && visit) session.savedState = visit.returnState;
    if (a && session) {
      session.savedState = a.capture();
      if (a.vehicle)
        session.savedState = {
          ...session.savedState,
          vehicle: false,
          vehicleState: undefined,
          position: this.sim.exitPosition(a) || SPAWN,
          speed: 0,
          vertical: 0,
          grounded: false,
        };
    }
    // The simulation owns both a safe landing and a delayed return if all
    // bays are blocked. Publish the release before discarding the driver.
    const releasedCar = a && this.sim.disconnectVehicle(a);
    if (releasedCar) this.publishCar(releasedCar);
    this.connections.delete(id);
    this.doorInteractions.forgetActor(id);
    this.emoteExpiry.delete(id);
    this.sim.remove(id);
    store.players.delete(id);
    this.inputQueues.delete(id);
    const s = sessions.get(client.auth.token);
    if (s) s.expires = Date.now() + SESSION_RECONNECT_TTL_MS;
    this.broadcastPresence();
    this.syncSocial();
  }
  onDispose() {
    this.minigames.dispose();
    this.doorInteractions?.dispose();
    this.sim.dispose();
    if (singletonRoomId === this.roomId) {
      store.clearChatOrigins();
      singletonRoomId = undefined;
    }
    if (activeRoom === this) activeRoom = undefined;
  }
  updateAccountProfile(id: string, profile: Profile) {
    const client = this.connections.get(id);
    if (client?.auth.login) {
      const player = store.players.get(id) ?? this.minigames.player(id);
      if (player) Object.assign(player, profile);
      this.broadcastPresence();
    }
    this.syncSocial();
  }
  private rememberContactNames(...ids: string[]) {
    for (const id of ids) {
      const nickname = store.players.get(id)?.nickname;
      if (nickname) store.knownNames.set(id, nickname);
    }
  }
  private changeSocial(c: Client, target: string, change: () => void | Promise<void>) {
    const id = c.auth.id;
    if (!store.rate(id, "social-queue", 12, 10000)) return;
    const inWorld = () => this.connections.get(id) === c && !this.minigames.has(id);
    this.socialWrites = this.socialWrites.then(async () => {
      if (target !== id && inWorld()) await change();
    }).catch(error => {
      if (inWorld()) c.send("notice", error instanceof Error ? error.message : "account-storage-unavailable");
    });
  }
  private award(name: string) {
    if (!accounts) {
      this.broadcast("reward", name, { except: this.minigames.absent });
      return;
    }
    const ids = [...this.connections.keys()].filter(id => !this.minigames.has(id));
    if (!ids.length) return;
    void accounts.run("reward", ids, name).then(awarded => {
      for (const id of awarded)
        if (!this.minigames.has(id)) this.connections.get(id)?.send("reward", name);
    }, reportAccountFailure);
  }
  private captureCheckpoint(id: string) {
    const actor = this.sim.actors.get(id);
    if (!actor?.grounded || actor.vehicle) return;
    const previous = this.accountCheckpoints.get(id);
    if (previous && Math.hypot(actor.position.x - previous.position.x,
      actor.position.z - previous.position.z, actor.position.y - previous.position.y) < 0.1 &&
      Math.abs(actor.yaw - previous.yaw) < 0.05) return;
    const position = this.sim.safeWalkingPosition(actor, actor.position);
    if (position && Number.isFinite(actor.yaw)) this.accountCheckpoints.set(id, { position, yaw: actor.yaw });
  }
  saveCheckpoints(): Promise<void> {
    if (this.checkpointWrite) return this.checkpointWrite;
    if (!accounts || !this.accountCheckpoints.size) return Promise.resolve();
    const entries = [...this.accountCheckpoints];
    this.accountCheckpoints.clear();
    this.checkpointWrite = accounts.run("checkpoints", entries).then(() => {
      this.checkpointWrite = undefined;
      return this.saveCheckpoints();
    }, () => {
      this.checkpointWrite = undefined;
      for (const [id, checkpoint] of entries)
        if (!this.accountCheckpoints.has(id)) this.accountCheckpoints.set(id, checkpoint);
      reportAccountFailure();
    });
    return this.checkpointWrite;
  }
  async flushAccountWrites() {
    for (const id of this.connections.keys()) this.captureCheckpoint(id);
    await this.saveCheckpoints();
    await this.socialWrites;
  }
  private receiveChat(client: Client, data: {
    channel?: unknown;
    text?: unknown;
    requestId?: unknown;
    replyTo?: unknown;
  } | null | undefined) {
    const sender = client.auth?.id;
    if (typeof sender !== "string" || this.connections.get(sender) !== client) return;
    const unavailable = "Zprávu se nepodařilo odeslat.";
    const requestId = data?.requestId;
    if (
      requestId !== undefined &&
      (typeof requestId !== "string" || requestId.length < 1 ||
        requestId.length > 80 || /[^a-zA-Z0-9_-]/.test(requestId))
    ) {
      client.send("notice", unavailable);
      return;
    }
    let reason: string | undefined;
    try {
      const accepted = store.deliverChat(sender, data?.channel, data?.text, data?.replyTo, (to, message) => {
        const target = this.connections.get(to);
        if (
          this.minigames?.has(to) ||
          !(target instanceof WebSocketClient) ||
          target.readyState !== target.ref.OPEN
        ) return false;
        try {
          if (target.state === ClientState.JOINING && to !== sender) {
            // Preserve the join queue without recording an audience grant
            // before the original message can reach an established socket.
            target.send("chat", message.reply ? { ...message, reply: { unavailable: true } } : message);
            return false;
          }
          if (target.state !== ClientState.JOINED) return false;
          target.send("chat", message);
          return true;
        } catch {
          return false;
        }
      });
      if (!accepted) reason = unavailable;
    } catch (error) {
      reason = error instanceof ChatRejected ? error.message : unavailable;
    }
    if (requestId !== undefined) {
      const result: ChatSendResult = reason
        ? { requestId, ok: false, reason }
        : { requestId, ok: true };
      client.send("chat-result", result);
    } else if (reason) {
      client.send("notice", reason);
    }
  }
  safe(c: Client, action: () => void) {
    try {
      action();
    } catch (error) {
      c.send(
        "notice",
        error instanceof Error ? error.message : "Akce se nezdařila.",
      );
    }
  }
  sendAuthority(
    c: Client,
    resync = false,
    resyncReason?: Authority["resyncReason"],
  ) {
    const actor = this.sim.actors.get(c.auth.id),
      queue = this.inputQueues.get(c.auth.id);
    if (!actor || !queue) return;
    const frontier = queue.frontier(), world = this.doorInteractions.identity.worldEpoch, revision = this.doorInteractions.revision;
    const flow: OwnerAuthorityWindow | undefined = c.userData?.ownerAuthorityWindow;
    const kind = flow?.classify(frontier.inputEpoch, frontier.tick, world, revision, resync);
    if (kind === "skip") return;
    // Join already sends its complete snapshot before welcome.
    if (resync && resyncReason !== "join") this.sendDoorSnapshot(c);
    const authority: Authority = {
      ...frontier,
      time: this.simulationClock.time,
      state: actor.capture(),
      resync,
      network: this.captureNetworkDiagnostics(queue),
      doorRevision: revision,
      doorWorldEpoch: world,
    };
    if (flow && kind) {
      const progress = flow.receipt(kind, frontier.inputEpoch, frontier.tick);
      if (progress !== undefined) authority.ownerProgressTick = progress;
    }
    if (resyncReason) authority.resyncReason = resyncReason;
    if (authorityTraceRun) authority.trace = {
      id: wireTrace ? "stx-a-" + authorityTraceRun + "-" + ++authorityTraceSequence + "~"
        : authorityTraceRun + ":" + ++authorityTraceSequence,
      sentAtMs: wireNow(),
    };
    if (authority.trace && wireTrace) wireTrace.record("authority-trace-send", {
      ...authorityTraceFields(authority), simulationAtMs: authority.time,
      inputQueueDepth: authority.network?.queue.depth, ack: authority.ack,
    }, authority.trace.sentAtMs);
    c.send("authoritative", authority);
    if (flow && kind) flow.sent(kind, frontier.inputEpoch, frontier.tick, world, revision);
    production?.authority(resyncReason);
    if (authority.trace && wireTrace) wireTrace.record("server-colyseus-send-returned", authorityTraceFields(authority));
    else if (authority.trace) console.log(JSON.stringify({
      kind: "authority-trace-send", ...authorityTraceFields(authority),
      sendReturnedAtMs: performance.timeOrigin + performance.now(), simulationAtMs: authority.time,
    }));
  }
  private sendDoorSnapshot(c: Client) {
    if (
      this.connections.get(c.auth.id) !== c ||
      !this.inputQueues.has(c.auth.id)
    )
      return;
    c.send(
      "doorSnapshot",
      this.doorInteractions.snapshot(this.simulationClock.tick),
    );
  }
  private resetInputEpoch(id: string, queue: TimelineInputQueue) {
    const before = wireTrace ? queue.diagnostics() : undefined;
    queue.reset(++this.nextInputEpoch, this.simulationClock.tick);
    if (before) wireTrace?.record("server-input-epoch-reset", {
      tick: this.simulationClock.tick, previousEpoch: before.inputEpoch,
      inputEpoch: this.nextInputEpoch, discardedPending: before.depth,
    });
    const player = store.players.get(id);
    if (player) player.ack = 0;
  }
  private captureNetworkDiagnostics(queue: TimelineInputQueue) {
    return {
      queue: queue.diagnostics(performance.now()),
      clock: this.networkClockTiming.snapshot(),
    };
  }
  captureMotion(): MotionPacket {
    return {
      time: this.simulationClock.time,
      tick: this.simulationClock.tick,
      car: this.sim.car.capture(),
      fleet: this.fleet.capture(),
      rows: [...store.players.values()].map((p) => [
        p.id,
        p.x,
        p.y,
        p.z,
        p.yaw,
        p.speed,
        p.ack,
        p.vehicle ? 1 : 0,
        p.zone,
        p.grounded,
      ]),
    };
  }
  sendMotionKeyframe(c: Client) {
    c.send("motion", this.motionEncoder.keyframe(this.captureMotion()));
  }
  broadcastPresence() {
    this.broadcast("presence", [...store.players.values()], { except: this.minigames.absent });
  }
  syncSocial(ids: Iterable<string> = this.connections.keys()) {
    for (const id of ids)
      if (!this.minigames.has(id)) this.connections.get(id)?.send("social", store.privateState(id));
  }
}
const http = createServer();
function reportAccountFailure() {
  if (production) production.accountStorageFailure();
  else console.warn("[account] account storage operation failed");
}
gateway?.onRevoke(hash => {
  if (!activeRoom) return;
  for (const client of activeRoom.connections.values())
    if (client.auth.login?.hash === hash) activeRoom.kickClient(client.sessionId, 4401);
});
const listenHost = config.host;
const sessionDiagnostics = createSessionDiagnosticsHandler({
  listenHost,
  directory: wireTrace ? process.env.STRAHOV_SESSION_DIAGNOSTICS_DIR : undefined,
});
const localBenchmarks = createLocalBenchmarkHandler({ listenHost });
const chatMonitor = createOptionalChatMonitor(process.env, () => {
  console.warn("[AI] Invalid configuration; chat monitoring is disabled.");
});
const crazyTypka = createOptionalCrazyTypkaService(
  { monitoring: chatMonitor?.monitoring },
  () => console.warn("[AI] Invalid configuration; Crazy Typka is disabled."),
);
const feedback = await createFeedbackService({
  onDiagnostic(event) {
    // Projekce obsahuje jen stav konfigurace a sanitizované kódy, ne hlášení,
    // přístupové údaje nebo soukromé odkazy. Potvrzení příjmu zůstává lokální.
    if (event.kind === "configuration") {
      console.info("[feedback] configuration", event.configuration);
    } else {
      console.warn("[feedback]", event);
    }
  },
});
const handleApi = async (req: IncomingMessage, res: ServerResponse) => {
  const path = req.url?.split("?")[0];
  if (isAccountPath(path) || (path === "/api/session" && authMode !== "local")) {
    try {
      if (path === "/api/session" && req.method === "POST" && gateway)
        await gateway.issue(req, res, worldId);
      else if (gateway && await gateway.handle(req, res)) return;
      else if (path === "/api/auth/session" && req.method === "GET")
        reply(res, 200, { mode: authMode, account: null });
      else reply(res, gateway ? 404 : 503, { error: gateway ? "not-found" : "auth-unavailable" });
    } catch {
      reportAccountFailure();
      if (!res.writableEnded) reply(res, 503, { error: "auth-unavailable" });
    }
    return;
  }
  if (await feedback.handle(req, res)) return;
  if (await sessionDiagnostics(req, res)) return;
  if (await localBenchmarks(req, res)) return;
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type,Authorization");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Type", "application/json");
  if (req.method === "OPTIONS") {
    res.writeHead(204).end();
    return;
  }
  if (req.url === "/api/health") {
    readiness.reply(res);
    return;
  }
  if (publicPresence(req, res)) return;
  if (req.url === "/api/weather") {
    res.end(JSON.stringify(await getWeather()));
    return;
  }
  if (req.url === "/api/demo-events") {
    res.end(JSON.stringify(store.events.filter((e) => !e.owner)));
    return;
  }
  if (req.url === "/api/session" && req.method === "POST") {
    try {
      const addr = req.socket.remoteAddress || "local";
      if (
        !consumeRate(
          issueRates,
          addr,
          150,
          SESSION_ISSUE_WINDOW_MS,
          Date.now(),
          MAX_SESSION_ISSUE_ADDRESSES,
        )
      ) {
        res.writeHead(429).end(
          JSON.stringify({
            error: "Příliš mnoho vstupů. Zkus to za minutu.",
          }),
        );
        return;
      }
      let body = "";
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 12000) throw new Error("Příliš velký požadavek.");
      }
      const raw = JSON.parse(body || "{}");
      if (raw.mode !== "multiplayer") {
        res
          .writeHead(403)
          .end(JSON.stringify({ error: "Host nemá multiplayerovou relaci." }));
        return;
      }
      const previous =
        typeof raw.resumeToken === "string"
          ? sessions.get(raw.resumeToken)
          : undefined;
      if (previous && previous.expires > Date.now()) {
        res.end(
          JSON.stringify({ token: raw.resumeToken, id: previous.id, worldId }),
        );
        return;
      }
      const token = randomBytes(32).toString("hex"),
        id = randomUUID();
      sessions.set(token, {
        id,
        profile: sanitizeProfile(raw.profile),
        expires: Date.now() + SESSION_RECONNECT_TTL_MS,
      });
      res.end(JSON.stringify({ token, id, worldId }));
      return;
    } catch {
      res.writeHead(400).end(JSON.stringify({ error: "Neplatný požadavek." }));
      return;
    }
  }
  if (req.url?.startsWith("/api/")) {
    res.writeHead(403).end(
      JSON.stringify({
        error:
          "Multiplayerová data vyžadují ověřenou dočasnou relaci přes herní spojení.",
      }),
    );
  }
};
const transportOptions: ConstructorParameters<typeof WebSocketTransport>[0] = {
  server: http,
  beforeUpgrade: async (_request, context) => {
    const started = production ? performance.now() : 0;
    let outcome: AuthOutcome = "allowed";
    try {
      if (authMode === "local") return;
      if (!gateway) {
        outcome = "error";
        return new Response(null, { status: 503 });
      }
      if (!gateway.sameOrigin(context.headers) || !await gateway.session(context.headers)) {
        outcome = "denied";
        return new Response(null, { status: 401 });
      }
    } catch {
      outcome = "error";
      reportAccountFailure();
      return new Response(null, { status: 503 });
    } finally {
      production?.upgradeAuthorization(outcome, performance.now() - started);
    }
  },
};
const server = new Server({
  transport: production ? new ObservedWebSocketTransport(transportOptions, production)
    : new WebSocketTransport(transportOptions),
  logger: production?.libraryLogger,
  greet: false,
  express: (app) => {
    if (chatMonitor?.admin) app.use(chatMonitor.admin);
    app.use((req: IncomingMessage, res: ServerResponse, next: () => void) => {
      if (req.url?.startsWith("/api/")) void handleApi(req, res);
      else next();
    });
    if (staticClient) app.use(staticClient);
  },
});
// Colyseus dispatches matchmaking before Express. Enforce this at its controller,
// before a rejected create request can construct a second physics simulation.
matchMaker.controller.exposedMethods = ["joinById"];
if (authMode !== "local") {
  matchMaker.controller.getCorsHeaders = (headers): Record<string, string> =>
    gateway?.sameOrigin(headers) ? {
      "Access-Control-Allow-Origin": headers.get("origin")!,
      Vary: "Origin",
    } : { "Access-Control-Allow-Origin": "null", "Access-Control-Allow-Credentials": "false" };
}
server.onBeforeShutdown(async () => {
  readiness.stop();
  try {
    await activeRoom?.flushAccountWrites();
    await crazyTypka.close();
    try {
      await feedback.close();
    } finally {
      await chatMonitor?.close();
    }
  } catch (error) {
    production?.stop("before-shutdown-error");
    throw error;
  }
});
server.onShutdown(async () => {
  try {
    await accounts?.close();
  } catch (error) {
    production?.stop("shutdown-error");
    throw error;
  } finally {
    production?.stop();
  }
});
server.define("strahov", StrahovRoom);
await server.listen(config.port, listenHost);
attachCrazyTypkaHttpRoute(http, crazyTypka);
if (production) http.prependListener("request", production.observeHttp);
const room = await matchMaker.createRoom("strahov", {});
worldId = room.roomId;
readiness.ready();
console.log(
  `Strahov multiplayer: http://${listenHost.includes(":") ? `[${listenHost}]` : listenHost}:${config.port} — world ${worldId}`,
);
