import type { JetSnapshot } from "../shared/vehicle-flight";
import type { VehicleEntity } from "../shared/vehicle";
import { VEHICLES } from "../shared/vehicle-models";

type DrivenCar = Pick<VehicleEntity, "model" | "flying" | "jetCharge" | "jetThrust">;

/** Snapshot at HUD / diagnostic cadence. Never infer thrust from flight or key state. */
export function driverIndicators(car: DrivenCar | undefined, inCockpit: boolean) {
  const jets = car?.model === VEHICLES.roadster;
  return {
    driverView: !!car && inCockpit,
    flightAvailable: jets,
    flying: jets && car.flying,
    jetCharge: jets ? car.jetCharge : 0,
    jetThrust: jets ? car.jetThrust : 0,
  };
}

/** A matching pose can still have a different remaining burn. Deltas are
 * discrete values from the same fixed-step simulation, not estimates. */
export function sameJetState(a: JetSnapshot, b: JetSnapshot) {
  return a.flying === b.flying && a.jetCharge === b.jetCharge &&
    a.jetThrust === b.jetThrust && a.jetDrive === b.jetDrive;
}
