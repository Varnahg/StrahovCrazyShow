import type { CadDoorSnapshot, CadDoorWorldDefinition } from "../../shared/cad-doors";
import type { Player, Vec3 } from "../../shared/types";
import type { VehicleModel } from "../../shared/vehicle-models";

export type PassingVehicle = Readonly<{ id: string; position: Vec3; dimensions: { z: number } }>;

/** Borrowed for this call only. No Rapier snapshots, input callbacks or network events. */
export type AudioFrame = Readonly<{
  player: Pick<Player, "x" | "y" | "z" | "yaw" | "speed" | "zone" | "vehicle">;
  renderPosition?: Vec3;
  race?: Readonly<{
    boosting: boolean;
    drifting: boolean;
    throttle: number;
    boostPower?: number;
  }>;
  grounded: boolean;
  car?: {
    id: string;
    model: VehicleModel;
    flying: boolean;
    jetThrust?: number;
    jetDrive?: number;
    body: { linvel(): Vec3 };
  };
  camera: { position: Vec3; getViewMatrix(): { m: ArrayLike<number> } };
  cockpit: boolean;
  keys: ReadonlySet<string>;
  traffic: readonly PassingVehicle[];
  velocities: ReadonlyMap<string, { x: number; z: number }>;
  doors?: CadDoorSnapshot | null;
  doorDefinitions?: readonly Pick<CadDoorWorldDefinition, "id" | "closedHandle">[];
  rain?: number;
}>;
