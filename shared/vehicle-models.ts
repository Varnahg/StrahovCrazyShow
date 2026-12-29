/** Manufacturer envelopes in mm and arcade calibration in SI. Sources and
 * the parking checks are documented in drive-20261229.md. */
type Drive = "FWD" | "RWD" | "AWD" | "4×4";
function model(
  name: string, drive: Drive, dimensions: [number, number, number, number],
  mass: number, maxForwardSpeed: number, acceleration: number, deceleration: number,
  maxSteering: number, maxLateralAcceleration: number, wheelRadius: number,
) {
  const [l, w, h, base] = dimensions;
  const length = l / 1000, width = w / 1000, height = h / 1000;
  const wheelbase = base / 1000;
  const wheels = [-1, 1, -1, 1].map((sign, i) => ({
    x: sign * (width / 2 - 0.13), y: wheelRadius + 0.32,
    z: (i < 2 ? 1 : -1) * wheelbase / 2,
  }));
  return Object.freeze({
    name, drive, length, width, height, wheelbase, mass, wheels, wheelRadius,
    maxForwardSpeed, maxSteering, maxLateralAcceleration,
    engineForce: mass * acceleration, brakeForce: mass * deceleration,
    frontShare: drive === "FWD" ? 1 : drive === "RWD" ? 0 : drive === "4×4" ? 0.5 : 0.4,
    clearance: drive === "4×4" ? 0.32 : 0.22,
  });
}

export const VEHICLES = {
  octavia: model("Škoda Octavia RS 2.0 TSI", "FWD", [4702,1829,1457,2681], 1450, 33, 7.4, 12, 0.57, 9.5, 0.335),
  m5: model("BMW M5 E60", "RWD", [4855,1846,1469,2889], 1780, 40, 9.6, 12.6, 0.55, 10.1, 0.35),
  ranger: model("Ford Ranger Wildtrak 3.2 TDCi", "4×4", [5359,1867,1848,3220], 2210, 26, 5.5, 9.4, 0.5, 7.6, 0.399),
  yaris: model("Toyota GR Yaris", "AWD", [3995,1805,1455,2560], 1280, 31, 8.6, 12.4, 0.61, 11, 0.325),
  golf: model("Volkswagen Golf VII", "FWD", [4255,1799,1452,2637], 1240, 28, 6.2, 10.8, 0.59, 9.1, 0.312),
  felicia: model("Škoda Felicia 1.3", "FWD", [3855,1635,1415,2450], 945, 21, 4.6, 9.8, 0.6, 8.2, 0.284),
  scenic: model("Renault Scénic II 1.9 dCi", "FWD", [4259,1805,1620,2685], 1480, 24, 5.7, 10.1, 0.56, 8.3, 0.322),
  roadster: model("Tesla Roadster", "AWD", [4480,1990,1260,2750], 1760, 44, 11.6, 13, 0.54, 11.2, 0.331),
} as const;
export type VehicleModel = ReturnType<typeof model>;

// Slot number is an identity, independent of manifest order and occupancy.
export const FLEET_MODELS: ReadonlyMap<string, VehicleModel> = new Map([
  ["campus-car", VEHICLES.octavia] as const,
  ...([
    "golf", "yaris", "felicia", "ranger", "scenic", "felicia",
    "octavia", "golf", "roadster", "felicia", "golf", "yaris",
    "felicia", "golf", "octavia", "felicia", "m5", "golf",
    "golf", "scenic", "ranger", "yaris", "octavia", "golf",
  ] as const).map((key, i) => [`photo-central-bay-${i + 1}`, VEHICLES[key]] as const),
]);

export const vehicleModel = (id = "campus-car") => FLEET_MODELS.get(id) ?? VEHICLES.octavia;
