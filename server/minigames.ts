import type { ActorState } from "../shared/netcode";
import type { Player } from "../shared/types";

/** A private simulation shares only the authenticated connection and fixed clock. */
export interface Activity {
  join(id: string, name: string, supportsTracks?: boolean): boolean;
  handle(id: string, message: unknown): void;
  drop(id: string): void;
  step(): void;
  dispose(): void;
}

type Visit<T> = {
  connection: T;
  activity: Activity;
  player: Player;
  returnState: ActorState;
};

export class Minigames<T> {
  private readonly visitors = new Map<string, Visit<T>>();
  private readonly active = new Map<Activity, number>();
  readonly absent: T[] = [];

  get size() { return this.visitors.size; }
  has(id: string) { return this.visitors.has(id); }
  player(id: string) { return this.visitors.get(id)?.player; }
  enter(connection: T, activity: Activity, player: Player, returnState: ActorState, supportsTracks = false) {
    const id = player.id;
    if (returnState.vehicle || this.has(id) || !activity.join(id, player.nickname, supportsTracks)) return false;
    this.visitors.set(id, { connection, activity, player, returnState });
    this.absent.push(connection);
    this.active.set(activity, (this.active.get(activity) ?? 0) + 1);
    return true;
  }
  handle(id: string, connection: T, message: unknown) {
    const visit = this.visitors.get(id);
    if (visit && visit.connection === connection) visit.activity.handle(id, message);
  }
  take(id: string, connection: T, disconnected = false) {
    const visit = this.visitors.get(id);
    if (!visit || visit.connection !== connection) return;
    this.visitors.delete(id);
    this.absent.splice(this.absent.indexOf(connection), 1);
    const count = this.active.get(visit.activity)! - 1;
    if (count) this.active.set(visit.activity, count);
    else this.active.delete(visit.activity);
    if (disconnected) visit.activity.drop(id);
    return visit;
  }
  step() {
    for (const activity of this.active.keys()) activity.step();
  }
  dispose() {
    const activities = [...this.active.keys()];
    this.visitors.clear();
    this.absent.length = 0;
    this.active.clear();
    for (const activity of activities) activity.dispose();
  }
}
