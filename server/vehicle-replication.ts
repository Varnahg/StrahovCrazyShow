import type { VehicleEntity } from "../shared/vehicle";
import type { PublicVehicle } from "../shared/vehicle-replication";

/** Unused bays are identical on both ends. Retain the last parked pose for
 * joins and resyncs without polling 24 fixed Rapier bodies on every tick. */
export class FleetPublisher {
  private readonly poses = new Map<VehicleEntity, PublicVehicle>();

  changed(car: VehicleEntity) {
    if (car.id !== "campus-car") this.poses.set(car,car.capture());
  }

  capture(): PublicVehicle[] | undefined {
    if (!this.poses.size) return;
    const result: PublicVehicle[]=[];
    for (const [car,previous] of this.poses) {
      if (car.parked && previous.parked) result.push(previous);
      else {
        const current=car.capture();
        this.poses.set(car,current);
        result.push(current);
      }
    }
    return result;
  }
}
