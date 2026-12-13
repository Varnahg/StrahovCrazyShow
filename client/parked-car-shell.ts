import car from "../shared/data/assets/vehicles-manifest.json";
import { Panel, type Point } from "./vehicle-shell-panel";

const up: Point = [0, 1, 0];
const down: Point = [0, -1, 0];

// Longitudinal sections sampled in metres from the normalized CC0 FAR asset
// (1ccf7c89). Keep its axle positions, waist, hood taper and rounded bumpers.
type Section = [z: number, lowerWidth: number, lowerY: number, shoulderWidth: number,
  shoulderY: number, sillWidth: number, sillY: number];

function arch(centre: number, height: number, shoulder: number): Section[] {
  const radius = 0.396;
  const stations = Array.from({ length: 7 }, (_, index) =>
    centre - radius * Math.cos(index * Math.PI / 6));
  // Align the front hood and dashboard exactly with the lower windscreen.
  if (centre > 0) stations.splice(2, 0, 0.778);
  return stations.map(z => {
    const lower = height + Math.sqrt(Math.max(0, radius ** 2 - (z - centre) ** 2));
    return [z, 0.977, lower, shoulder, 0.86, 0.892, z > 0.778 ? 1.06 - (z - 0.778) * 0.07 : 1.06];
  });
}

function body(paint: Panel, black: Panel, interior: Panel) {
  const [front, , rear] = car.wheelCentres;
  const stations: Section[] = [
    [-1.752, 0.72, 0.32, 0.74, 0.856, 0.658, 0.975],
    [-1.7, 0.802, 0.308, 0.847, 0.863, 0.786, 1.004],
    [-1.527, 0.89, 0.31, 0.933, 0.865, 0.892, 1.06],
    ...arch(rear[2], rear[1], 0.96),
    [0, 0.919, 0.33, 0.97, 0.864, 0.892, 1.06],
    ...arch(front[2], front[1], 0.969),
    [1.574, 0.91, 0.312, 0.95, 0.864, 0.85, 0.992],
    [1.7, 0.835, 0.31, 0.875, 0.85, 0.793, 0.946],
    [1.758, 0.69, 0.308, 0.747, 0.847, 0.683, 0.909],
  ];
  const contour = ([z, lowerWidth, lowerY, shoulderWidth, shoulderY, sillWidth, sillY]: Section,
    sign: number): Point[] => [
    [sign * 0.68, 0.252, z],
    [sign * 0.68, lowerY, z],
    [sign * lowerWidth, lowerY, z],
    [sign * shoulderWidth, shoulderY, z],
    [sign * sillWidth, sillY, z],
  ];
  const rings = stations.map(station => ({
    z: station[0], left: contour(station, -1), right: contour(station, 1),
  }));
  const sidePanels = (side: Point, a: Point[], b: Point[]) => {
    black.face(side, a[0], b[0], b[1], a[1]);
    black.face(down, a[1], b[1], b[2], a[2]);
    paint.face(side, a[2], b[2], b[3], a[3]);
    paint.face(side, a[3], b[3], b[4], a[4]);
  };
  for (let i = 1; i < rings.length; i++) {
    const previous = rings[i - 1], current = rings[i];
    sidePanels([-1, 0, 0], previous.left, current.left);
    sidePanels([1, 0, 0], previous.right, current.right);
    const top = current.z <= -1.527 || previous.z >= 0.778 ? paint : interior;
    top.face(up, previous.left[4], previous.right[4], current.right[4], current.left[4]);
  }
  const first = rings[0], last = rings[rings.length - 1];
  black.face(down, first.left[0], first.right[0], last.right[0], last.left[0]);
  for (const { left, right, z } of [first, last]) {
    const end: Point = [0, 0, z];
    paint.face(end, left[0], right[0], right[1], left[1]);
    paint.face(end, left[2], right[2], right[3], left[3]);
    paint.face(end, left[3], right[3], right[4], left[4]);
  }
}

function cabin(paint: Panel, black: Panel, glass: Panel, interior: Panel) {
  // The three belts trace the measured curvature of the eight panes.
  const belt = (x: number, y: number, rear: number, front: number, side: number): Point[] =>
    [rear, rear + 0.068, -0.713, -0.664, -0.056, -0.008, front - 0.072, front]
      .map(z => [side * x, y, z]);
  const sections = (side: number) => [
    belt(0.892, 1.06, -1.527, 0.778, side),
    belt(0.848, 1.2, -1.303, 0.52, side),
    belt(0.743, 1.425, -0.929, 0.223, side),
  ];
  const left = sections(-1), right = sections(1);
  const trim = [paint, glass, black, glass, black, glass, paint];
  for (let i = 1; i < left.length; i++) {
    for (const panes of [left, right]) {
      const a = panes[i - 1], b = panes[i];
      for (const [j, panel] of trim.entries())
        panel.face([a[0][0], 0, 0], a[j], a[j + 1], b[j + 1], b[j]);
    }
    for (const edge of [0, trim.length])
      glass.face([0, 0, edge ? 1 : -1], left[i - 1][edge], right[i - 1][edge],
        right[i][edge], left[i][edge]);
  }
  const roof = (x: number, y: number): Point[] => [
    [-x, y, -0.929], [x, y, -0.929], [x, y, 0.223], [-x, y, 0.223],
  ];
  const rim = roof(0.743, 1.425), top = roof(0.644, 1.47);
  for (let i = 0; i < rim.length; i++) {
    const next = (i + 1) % rim.length;
    paint.face(up, rim[i], rim[next], top[next], top[i]);
  }
  paint.face(up, top[0], top[1], top[2], top[3]);
  paint.box([-0.037, 1.47, -0.83], [0.037, 1.56, -0.695]);
  for (const side of [-1, 1]) {
    black.box([side * 0.842, 1.095, 0.587], [side * 0.963, 1.141, 0.664]);
    paint.box([side * 0.952, 1.108, 0.58], [side * 1.02, 1.196, 0.815]);
    black.face([side, 0, 0], [side * 0.892, 1.063, -1.457], [side * 0.892, 1.063, 0.698],
      [side * 0.89, 1.084, 0.667], [side * 0.89, 1.084, -1.425]);
    for (const z of [-1.05, 0]) {
      interior.box([side * 0.17, 1.057, z - 0.05], [side * 0.685, 1.22, z + 0.05]);
      interior.box([side * 0.28, 1.22, z - 0.035], [side * 0.58, 1.29, z + 0.035]);
    }
  }
}

function trimPanels(parts: Map<string, Panel>) {
  const black = parts.get("Body:black")!;
  const chrome = parts.get("Body:chrome")!;
  const white = parts.get("Body:white")!;
  const front: Point = [0, 0, 1], rear: Point = [0, 0, -1];
  const panel = (part: Panel, x: number, y: number, z: number, halfWidth: number, height: number) =>
    part.face(z > 0 ? front : rear, [x - halfWidth, y, z], [x + halfWidth, y, z],
      [x + halfWidth, y + height, z], [x - halfWidth, y + height, z]);
  panel(chrome, 0, 0.566, 1.765, 0.472, 0.234);
  panel(black, 0, 0.588, 1.77, 0.45, 0.19);
  panel(black, 0, 0.33, 1.762, 0.54, 0.11);
  panel(white, 0, 0.65, 1.78, 0.214, 0.104);
  panel(black, 0, 0.47, -1.761, 0.32, 0.19);
  panel(white, 0, 0.517, -1.767, 0.214, 0.104);
  panel(black, 0, 0.327, -1.761, 0.622, 0.058);
  parts.get("Body:brakelamp")!.face(rear,
    [-0.263, 1.332, -1.094], [0.263, 1.332, -1.094],
    [0.263, 1.353, -1.06], [-0.263, 1.353, -1.06]);
  for (const s of [-1, 1]) {
    const frontLens = parts.get("Body:frontlamp")!;
    const rearLens = parts.get("Body:redlens")!;
    panel(frontLens, s * 0.593, 0.77, 1.772, 0.153, 0.107);
    frontLens.face(front, [s * 0.746, 0.77, 1.772], [s * 0.81, 0.78, 1.745],
      [s * 0.798, 0.88, 1.743], [s * 0.746, 0.877, 1.772]);
    panel(rearLens, s * 0.605, 0.65, -1.762, 0.135, 0.164);
    rearLens.face(rear, [s * 0.74, 0.65, -1.762], [s * 0.879, 0.642, -1.692],
      [s * 0.862, 0.843, -1.692], [s * 0.74, 0.814, -1.762]);
    panel(chrome, s * 0.605, 0.677, -1.766, 0.102, 0.045);
    panel(black, s * 0.634, 0.406, 1.763, 0.085, 0.137);
    panel(parts.get("Body:clearlens")!, s * 0.634, 0.44, 1.77, 0.049, 0.074);
    for (const z of [-0.59, 0.084])
      black.face([s, 0, 0], [s * 0.954, 0.925, z], [s * 0.954, 0.925, z + 0.143],
        [s * 0.94, 0.963, z + 0.143], [s * 0.94, 0.963, z]);
  }
}

function wheel(parts: Map<string, Panel>, index: number, sign: number) {
  const rubber = parts.get(`Wheel${index}:rubber`)!;
  const steel = parts.get(`Wheel${index}:steel`)!;
  const chrome = parts.get(`Wheel${index}:chrome`)!;
  const black = parts.get(`Wheel${index}:black`)!;
  const segments = 16;
  const ring = (step: number, x: number, radius: number): Point => {
    const angle = (step % segments) * 2 * Math.PI / segments;
    return [sign * x, radius * Math.cos(angle), radius * Math.sin(angle)];
  };
  const outer: Point = [sign, 0, 0], inner: Point = [-sign, 0, 0];
  for (let i = 0; i < segments; i++) {
    const a = ring(i, 0.121, car.wheelRadius), b = ring(i + 1, 0.121, car.wheelRadius);
    const c = ring(i + 1, -0.121, car.wheelRadius), d = ring(i, -0.121, car.wheelRadius);
    const rimA = ring(i, 0.123, 0.23), rimB = ring(i + 1, 0.123, 0.23);
    rubber.face([0, a[1], a[2]], a, b, c, d);
    rubber.face(outer, a, b, rimB, rimA);
    rubber.face(inner, d, c, [-0.121 * sign, 0, 0]);
    (i % 2 ? chrome : steel).face(outer, rimA, rimB, [0.126 * sign, 0, 0]);
    black.face(outer, ring(i, 0.127, 0.062), ring(i + 1, 0.127, 0.062), [0.129 * sign, 0, 0]);
  }
}

/** One local mesh per original material/part. Wheels use the same pivot-local
 * coordinates as the pack, so rotation and slope corrections stay shared. */
export function parkedCarShellGeometry(partNames: Iterable<string>) {
  const parts = new Map<string, Panel>();
  for (const key of partNames) parts.set(key, new Panel());
  const paint = parts.get("Body:paint")!, black = parts.get("Body:black")!;
  const interior = parts.get("Body:interior")!;
  body(paint, black, interior);
  cabin(paint, black, parts.get("Body:glass")!, interior);
  trimPanels(parts);
  for (const [index, centre] of car.wheelCentres.entries())
    wheel(parts, index, Math.sign(centre[0]));
  return new Map([...parts].map(([key, panel]) => [key, panel.geometry()]));
}
