/** Shared units: metres, seconds, +X east, +Z south. Forward is sin(yaw), cos(yaw). */
export const RACE_LIMIT = 8;
export const RACE_HZ = 60;
export const RACE_MAX_LAPS = 10;
export const RACE_COLORS = ["#de363d","#0087d4","#ffb224","#46b577","#aa6ade","#f8f6e8","#26354a","#f26ba4"] as const;
export type RaceStyle = "sport" | "stripe" | "club";
export type RacePhase = "lobby" | "countdown" | "running" | "results";
export type RaceControl = {
  throttle: -1 | 0 | 1;
  steer: -1 | 0 | 1; // +1 = D / right on the screen
  brake: boolean; // handbrake
  boost: boolean; // Shift held, metered by the authoritative 60 Hz simulation
};
export type RaceCommand =
  | { type: "join"; tracks?: true }
  | { type: "leave"; heat: number }
  | { type: "choose"; heat: number; color: number; style: RaceStyle }
  | { type: "laps"; heat: number; laps: number }
  | { type: "track"; heat: number; trackId: number }
  | { type: "ready"; heat: number; lapRevision: number; ready: boolean }
  | { type: "start"; heat: number; lapRevision: number }
  | { type: "reset"; heat: number }
  | ({ type: "drive"; heat: number; seq: number } & RaceControl);
export type RaceDriver = {
  slot: number; name: string; color: number; style: RaceStyle; ready: boolean;
  x: number; z: number; yaw: number; vx: number; vz: number;
  speed: number; // signed m/s
  braking?: boolean; // Authoritative brake state, absent on older frames.
  steer: number; // front wheel angle, radians
  drifting: boolean; charge: number; // 0..3, including fraction
  boosting: boolean; // active thrust including the short paid decay
  progress: number; // metres within lap
  lap: number; // one-based
  nextGate: number; // index in the selected track's gates, 0 is finish
  wrongWay: boolean; rank: number; // one-based
  bestMs: number | null; finishMs: number | null;
};
export type RaceFrame = {
  heat: number; tick: number; phase: RacePhase;
  host: number; laps: number; countdown: number; // seconds remaining, 0..3
  trackId?: number; // absent on older frames, equivalent to track 0
  lapRevision?: number; // lobby only, incremented on every track or lap count change
  elapsedMs: number; remainingMs: number;
  entrants?: number;
  finishers?: { slot: number; name: string; color: number; rank: number; finishMs: number }[];
  drivers: RaceDriver[];
};
export type RaceEvent =
  | { type: "frame"; you: number; frame: RaceFrame }
  | { type: "left"; heat: number; reason: string }
  | { type: "error"; reason: string };
export type TrackPoint = { x: number; z: number; y: number; yaw: number; s: number };
