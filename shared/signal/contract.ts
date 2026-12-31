/** Shared metres. yaw 0 = +Z, positive towards +X. Pitch is positive upwards. */
export const SIGNAL_LIMIT = 3;
export const SIGNAL_HZ = 60;
export const SIGNAL_PAGES = 8;
export type SignalPhase = "lobby" | "running" | "won" | "lost";
export type SignalControl = {
  forward: -1 | 0 | 1;
  right: -1 | 0 | 1;
  yaw: number;
  pitch: number;
  sprint: boolean;
  light: boolean;
};
export type SignalCommand =
  | { type: "join" }
  | { type: "leave" | "start" | "restart"; heat: number }
  | { type: "map"; heat: number; mapIndex: number }
  | { type: "pickup"; heat: number; note: number }
  | ({ type: "move"; heat: number; seq: number } & SignalControl);
export type SignalPlayer = {
  slot: number; name: string;
  x: number; z: number; yaw: number; pitch: number;
  alive: boolean; light: boolean;
  stamina: number; // 0..1
  noise: number; // 0..1 proximity, zero while hidden or caught
  mustMove?: boolean; // true only while this player must leave their last watch post
};
export type SignalFrame = {
  heat: number; tick: number; phase: SignalPhase;
  host: number; mapIndex: number; elapsedMs: number;
  collected: number; // bit mask, shared by the whole team
  players: SignalPlayer[];
  // During an absence XZ is the last visible pose, never the next hiding place.
  collector: { x: number; z: number; yaw: number; frozen: boolean; hidden?: boolean };
};
export type SignalEvent =
  | { type: "frame"; you: number; frame: SignalFrame }
  | { type: "left"; heat: number; reason: string }
  | { type: "error"; reason: string };
