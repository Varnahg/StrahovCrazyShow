import type { CadDoorSnapshot, CadDoorState } from "../shared/cad-doors";
import { DORM_COPIES_ENABLED } from "../shared/dorm-mode";

/** DoorTimeline publishes immutable arrays and replaces only the changed
 * values. This holds in both time directions and across same-tick changes.
 * A new baseline owns a fresh set of values. Full validation and restoration
 * remain the responsibility of the existing snapshot path. */
export function changedDoorStates(
  previous: CadDoorSnapshot,
  next: CadDoorSnapshot,
  applied: ReadonlyMap<string, CadDoorState>,
): CadDoorState[] | null {
  const before = previous.states, after = next.states;
  if (!DORM_COPIES_ENABLED ||
      previous.worldEpoch !== next.worldEpoch ||
      previous.definitionHash !== next.definitionHash ||
      before.length !== after.length || applied.size !== after.length ||
      !Object.isFrozen(before) || !Object.isFrozen(after)) return null;

  const changes: CadDoorState[] = [];
  for (let i = 0; i < after.length; i++) {
    const prior = before[i], state = after[i];
    if (prior === state) continue;
    // Check every changed ID before applying even the first one. Identical
    // references already belong to the validated previous snapshot.
    if (!prior || !state || prior.id !== state.id || applied.get(prior.id) !== prior ||
        typeof state.open !== "boolean" || !Object.isFrozen(state)) return null;
    // A close after an open can restore the pose but still change the revision.
    changes.push(state);
  }
  return changes.length === after.length ? null : changes;
}
